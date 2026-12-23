import { describe, it, expect, spyOn } from 'bun:test';
import type { BrainCandidate, BrainChoice } from '../kit/brain-door/index.js';
import { defaultJudge, defaultReviewer, defaultAcpReviewTimeoutSec, withReviewAccount, isReadOnlyReviewTool, makeAcpReviewLLM, makeLazyAcpReviewLLM } from './acp-reviewer.js';
import { debug } from '../debug/log.js';
import { AcpAgent, resolveAcpBinPath, type AcpAgentOpts } from '../acp/client.js';
import { AcpAgentManager } from '../acp/agent-manager.js';
import { CODEX_APP_SERVER_CAPS } from '../acp/codex-app-server-agent.js';
import type { ReviewImage } from './pr-reviewer.js';
import type { ElanousCapabilities } from '../acp/capabilities.js';
import { resolveTeamclaudeReviewRoute, subscriptionReviewerSpawn } from '../self-dev/review-provider-fallback.js';
import { withFakeBins } from '../ux-sim/fake-bin.js';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getAcpBackend } from '../acp/backend-registry.js';
import { effectiveCodexAccountName, withCodexAccountOverride } from '../oauth/codex-account-override.js';

// The reviewer nobody named = the brain door's pick for `review`, never a fixed vendor. A payer without a review body is not asked.
describe('defaultReviewer', () => {
  const door = (order: string[]) => ({ ask: (q: { role: string; admit?: (c: BrainCandidate) => string | null }) => {
    expect(q.role).toBe('review');
    const p = order.find(provider => !q.admit?.({ id: provider, provider } as BrainCandidate));
    return (p ? { ok: true, provider: p } : { ok: false, refused: order.map(o => `${o} out`).join(' · ') }) as BrainChoice;
  } });
  it('the door picks the vendor · GLM (zai) and OpenRouter never review', () => {
    expect(defaultReviewer(undefined, door(['agy', 'codex'])).backend).toBe('agy');
    expect(defaultReviewer(undefined, door(['zai', 'openrouter', 'claude'])).backend).toBe('claude');
    expect(defaultReviewer(undefined, door(['codex'])).backend).toBe('codex');
  });
  it('the judge skips a backend its agent registry does not hold (agy)', () => {
    expect(defaultJudge(door(['agy', 'claude'])).backend).toBe('claude');
  });
  it('none left → an error with the reasons, not codex', () => {
    expect(() => defaultReviewer(undefined, door(['zai']))).toThrow('no review brain: zai out');
  });
});

// ★ 리뷰어 퍼미션 화이트리스트(#5171 셀프리뷰 지적 반영) — read-only 만 허가, 변경/실행 차단.
describe('withReviewAccount', () => {
  const door = (account: string | null) => ({ ask: (q: { admit?: (c: BrainCandidate) => string | null }) => {
    expect(q.admit?.({ provider: 'agy' } as BrainCandidate)).toBeTruthy();
    return (account ? { ok: true, provider: 'codex', account } : { ok: false, refused: 'codex out' }) as BrainChoice;
  } });
  it('a codex reviewer runs on the account the door ranked first, through to the account choice of the child', async () => {
    const named = process.env.ELANOUS_CODEX_ACCOUNT?.trim();
    const seen = await withReviewAccount({ backend: 'codex' }, async () => { await Bun.sleep(1); return effectiveCodexAccountName(); }, door('third'));
    expect(seen).toBe(named || 'third');
  });
  it('an account already chosen for this call stays · another vendor and an empty door change nothing', () => {
    expect(withCodexAccountOverride('team', () => withReviewAccount({ backend: 'codex' }, () => effectiveCodexAccountName({}), door('third')))).toBe('team');
    expect(withReviewAccount({ backend: 'claude' }, () => effectiveCodexAccountName({}), door('third'))).toBeUndefined();
    expect(withReviewAccount({ backend: 'codex' }, () => effectiveCodexAccountName({}), door(null))).toBeUndefined();
  });
  it('the reviewer that is run gets it', async () => {
    let account: string | undefined;
    const llm = makeAcpReviewLLM({ cwd: '.', backend: 'codex', door: door('third'), createAgent: () => { account = effectiveCodexAccountName({}); throw new Error('stop here'); } });
    await expect(llm('x')).rejects.toThrow('stop here');
    expect(account).toBe('third');
  });
  // The door ranks team first when the review starts and third a moment later: the run stays on what was chosen.
  it('the account that was chosen is the account that runs, even when the ranking changes in between', async () => {
    const ranked = ['team', 'third']; let asked = 0, account: string | undefined;
    const moving = { ask: () => ({ ok: true, provider: 'codex', account: ranked[asked++] }) as BrainChoice };
    const llm = makeAcpReviewLLM({ cwd: '.', door: moving, createAgent: () => { account = effectiveCodexAccountName({}); throw new Error('stop here'); } });
    await expect(llm('x')).rejects.toThrow('stop here');
    expect([account, asked]).toEqual(['team', 1]);
    const { backend, account: chosen } = defaultReviewer(undefined, { ask: () => ({ ok: true, provider: 'codex', account: 'third' }) as BrainChoice });
    const carried = makeAcpReviewLLM({ cwd: '.', backend, account: chosen, door: moving, createAgent: () => { account = effectiveCodexAccountName({}); throw new Error('stop here'); } });
    await expect(carried('x')).rejects.toThrow('stop here');
    expect([account, asked]).toEqual(['third', 1]);
  });
});

describe('isReadOnlyReviewTool', () => {
  it('read-only kind 는 허가', () => {
    for (const k of ['read', 'search', 'fetch', 'think', 'switch_mode']) {
      expect(isReadOnlyReviewTool(k, 'anything')).toBe(true);
    }
  });

  it('변경/실행 kind 는 title 이 read-ish 여도 거부(kind 우선)', () => {
    for (const k of ['edit', 'delete', 'move', 'execute']) {
      expect(isReadOnlyReviewTool(k, 'Read the file')).toBe(false);
    }
  });

  it('Write/Bash(변경 kind) 거부', () => {
    expect(isReadOnlyReviewTool('edit', 'Write File')).toBe(false);
    expect(isReadOnlyReviewTool('execute', 'Bash: rm -rf')).toBe(false);
  });

  it('kind 미상이면 title 휴리스틱으로 read 계열만 허가', () => {
    expect(isReadOnlyReviewTool(undefined, 'Read File')).toBe(true);
    expect(isReadOnlyReviewTool(undefined, 'Grep')).toBe(true);
    expect(isReadOnlyReviewTool(undefined, 'Glob pattern')).toBe(true);
    expect(isReadOnlyReviewTool('other', 'List directory')).toBe(true);
  });

  it('kind 미상 + 비-read title 은 보수적 거부', () => {
    expect(isReadOnlyReviewTool(undefined, 'Write File')).toBe(false);
    expect(isReadOnlyReviewTool(undefined, 'Run command')).toBe(false);
    expect(isReadOnlyReviewTool('other', 'Execute script')).toBe(false);
    expect(isReadOnlyReviewTool(undefined, '')).toBe(false);
  });
});

// ⛔⭐⭐⭐ ACP 기본 백엔드 결속 — **두 경로가 한 값을 공유해야 한다** (2026-08-01 · JDG-S9).
//   교차 리뷰에서 `acp-reviewer` 와 `acp-judge` 의 기본값이 갈려
//   ***-32602 를 실제로 낸 것은 처음 안 고친 심판 경로였다.***
//   ⇒ 한 곳만 고치고 "그 기능을 고쳤다" 로 읽지 않는다. 이 검사가 전수를 고정한다.
describe('ACP 기본 백엔드 결속 (전수)', () => {
  const paths = [
    ['../agent-mission/acp-judge.ts', 'defaultJudge(input.door)'],
  ] as const;
  for (const [rel, expected] of paths) {
    it(`${rel} 이 상수를 공유한다`, async () => {
      const src = await Bun.file(new URL(rel, import.meta.url)).text();
      expect(src).toContain(expected);
      expect(src).not.toMatch(/backend \?\? 'claude'/);
    });
  }
});

const unsupportedCapabilities = {
  protocolVersion: 1,
  prompt: { image: false, audio: false },
  loadSession: false,
} as ElanousCapabilities;

function reviewAgent(opts: AcpAgentOpts, capabilities?: ElanousCapabilities): AcpAgent {
  return {
    start: async () => { if (capabilities) opts.onCapabilities?.(capabilities); },
    newSession: async () => 'session-1',
    selectSessionModel: async () => null,
    prompt: async () => ({ stopReason: 'end_turn' }),
    stop: async () => {},
    cancel: async () => {},
  } as unknown as AcpAgent;
}

describe('ACP reviewer backend factory', () => {
  it('uses a review-owned ACP child with the configured executor and scrubbed environment', async () => {
    const spawn = subscriptionReviewerSpawn({ provider: 'claude-acp' }, {
      PATH: '/bin', ANTHROPIC_API_KEY: 'key', ANTHROPIC_AUTH_TOKEN: 'token', NODE_ENV: 'test',
    }, 'http://localhost:3456');
    let child: { spec: { command: string; args: string[] }; env: NodeJS.ProcessEnv } | undefined;
    const start = spyOn(AcpAgent.prototype, 'start').mockImplementation(async function (this: AcpAgent) {
      child = this as unknown as typeof child;
    });
    const newSession = spyOn(AcpAgent.prototype, 'newSession').mockResolvedValue('session-1');
    const prompt = spyOn(AcpAgent.prototype, 'prompt').mockResolvedValue({ stopReason: 'end_turn' });
    const stop = spyOn(AcpAgent.prototype, 'stop').mockResolvedValue();
    const manager = spyOn(AcpAgentManager.prototype, 'getAgent');
    try {
      await makeAcpReviewLLM({ cwd: process.cwd(), backend: 'claude', backendSpec: spawn.backendSpec, env: spawn.env })('review');
      expect(start).toHaveBeenCalledTimes(1);
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(manager).not.toHaveBeenCalled();
      // The ACP adapter, never the interactive `teamclaude run`/`claude` CLI (that never answers the handshake).
      expect(child?.spec.command).toBe('claude-agent-acp');
      expect(child?.spec.args).toEqual([]);
      expect(child?.env.ANTHROPIC_BASE_URL).toBe('http://localhost:3456');
      expect(child?.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(child?.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    } finally {
      start.mockRestore(); newSession.mockRestore(); prompt.mockRestore(); stop.mockRestore(); manager.mockRestore();
    }
  });
  it('bounds the whole handshake (start → session → model select) with one deadline and stops the child', async () => {
    for (const [hang, phase] of [['start', 'initialize'], ['newSession', 'session-new'], ['selectSessionModel', 'model-select']] as const) {
      const agent = reviewAgent({ backendId: 'review-backend' });
      (agent as unknown as Record<string, unknown>)[hang] = () => new Promise(() => {});
      const stop = spyOn(agent, 'stop');
      const events: Array<{ event: string; data?: Record<string, unknown> }> = [];
      const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: Record<string, unknown>) => {
        if (category === 'acp-review') events.push({ event, data });
      }) as never);
      try {
        const t0 = Date.now();
        await expect(makeAcpReviewLLM({ cwd: process.cwd(), backend: 'review-backend', model: 'opus',
          handshakeTimeoutMs: 100, createAgent: () => agent })('review')).rejects.toThrow('ACP handshake timeout');
        expect(Date.now() - t0).toBeLessThan(5_000);
        expect(stop).toHaveBeenCalledTimes(1);
        expect(events.find(e => e.event === 'error')?.data).toMatchObject({ phase, provider: 'review-backend', toolCalls: 0,
          elapsedMs: expect.any(Number), phaseElapsedMs: expect.any(Number), classification: 'acp-timeout' });
      } finally { log.mockRestore(); }
    }
  });
  it('stops a production Grok child whose start never completes', async () => {
    const events: Array<{ event: string; data?: Record<string, unknown> }> = [];
    const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: Record<string, unknown>) => {
      if (category === 'acp-review') events.push({ event, data });
    }) as never);
    const start = spyOn(AcpAgent.prototype, 'start').mockImplementation(async () => new Promise(() => {}));
    const stop = spyOn(AcpAgent.prototype, 'stop').mockResolvedValue();
    try {
      await expect(makeAcpReviewLLM({ cwd: process.cwd(), backend: 'grok', handshakeTimeoutMs: 30 })('review'))
        .rejects.toThrow('ACP_REVIEW_TIMEOUT:grok: ACP handshake timeout');
      expect(stop).toHaveBeenCalledTimes(1);
      expect(events.find(e => e.event === 'error')?.data).toMatchObject({
        phase: 'spawn-initialize', provider: 'grok', toolCalls: 0, classification: 'acp-timeout',
        elapsedMs: expect.any(Number), phaseElapsedMs: expect.any(Number),
      });
    } finally { start.mockRestore(); stop.mockRestore(); log.mockRestore(); }
  });

  it('reaps a real Grok ACP subprocess after its initialize handshake stalls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'elanous-acp-review-timeout-'));
    const pidFile = join(dir, 'child.pid');
    const childFile = join(dir, 'stalled-agent.ts');
    writeFileSync(childFile, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nprocess.stdin.resume();\nsetInterval(() => {}, 1000);\n`);
    let pid: number | undefined;
    try {
      await expect(makeAcpReviewLLM({
        cwd: dir,
        backend: 'grok',
        backendSpec: { ...getAcpBackend('grok'), id: 'grok-test-fixture', command: process.execPath, args: [childFile], extraBinCandidates: [] },
        env: { PATH: process.env.PATH ?? '/usr/bin' },
        handshakeTimeoutMs: 1_000,
      })('review')).rejects.toThrow('ACP_REVIEW_TIMEOUT:grok: ACP handshake timeout');
      expect(existsSync(pidFile)).toBe(true);
      pid = Number(readFileSync(pidFile, 'utf8'));
      expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
      let alive = true;
      for (let attempt = 0; attempt < 50; attempt++) {
        try { process.kill(pid, 0); } catch { alive = false; break; }
        await Bun.sleep(20);
      }
      expect(alive).toBe(false);
    } finally {
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* already reaped */ } }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 5_000);

  it('canonicalizes a friendly backend alias, records its transport, and uses a review-owned manager', async () => {
    const events: Array<{ category: string; event: string; data?: Record<string, unknown> }> = [];
    const agent = reviewAgent({ backendId: 'codex-app-server' });
    const getAgent = spyOn(AcpAgentManager.prototype, 'getAgent').mockResolvedValue(agent);
    const stopAll = spyOn(AcpAgentManager.prototype, 'stopAll').mockResolvedValue();
    const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: Record<string, unknown>) => {
      events.push({ category, event, data });
    }) as never);
    try {
      await makeAcpReviewLLM({ cwd: process.cwd(), backend: 'codex' })('review prompt');
      expect(getAgent).toHaveBeenCalledWith('codex', expect.objectContaining({ cwd: process.cwd() }));
      expect(stopAll).toHaveBeenCalledTimes(1);
      expect(events).toContainEqual({
        category: 'acp-review',
        event: 'start',
        data: expect.objectContaining({
          requestedBackend: 'codex',
          backend: 'codex-app-server',
          transport: 'codex-app-server',
        }),
      });
    } finally {
      getAgent.mockRestore();
      stopAll.mockRestore();
      log.mockRestore();
    }
  });

  it('keeps the injected agent seam arbitrary and responsible for start and stop', async () => {
    let createdBackend: string | undefined;
    const agent = reviewAgent({ backendId: 'review-backend' });
    const start = spyOn(agent, 'start');
    const stop = spyOn(agent, 'stop');
    await makeAcpReviewLLM({
      cwd: process.cwd(),
      backend: 'review-backend',
      createAgent: (opts) => {
        createdBackend = opts.backendId;
        return agent;
      },
    })('review prompt');
    expect(createdBackend).toBe('review-backend');
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('disposes each review-owned manager after repeated reviews without accumulating process hooks', async () => {
    const baseline = {
      exit: process.listenerCount('exit'),
      sigint: process.listenerCount('SIGINT'),
      sigterm: process.listenerCount('SIGTERM'),
    };
    const start = spyOn(AcpAgent.prototype, 'start').mockResolvedValue();
    const newSession = spyOn(AcpAgent.prototype, 'newSession').mockResolvedValue('session-1');
    const prompt = spyOn(AcpAgent.prototype, 'prompt').mockResolvedValue({ stopReason: 'end_turn' });
    const stop = spyOn(AcpAgent.prototype, 'stop').mockResolvedValue();
    try {
      const review = makeAcpReviewLLM({ cwd: process.cwd(), backend: 'claude', resolveClaudeRoute: () => ({ reason: 'teamclaude-unavailable' }) });
      await review('first review');
      await review('second review');
      expect(stop).toHaveBeenCalledTimes(2);
      expect(process.listenerCount('exit')).toBe(baseline.exit);
      expect(process.listenerCount('SIGINT')).toBe(baseline.sigint);
      expect(process.listenerCount('SIGTERM')).toBe(baseline.sigterm);
    } finally {
      start.mockRestore();
      newSession.mockRestore();
      prompt.mockRestore();
      stop.mockRestore();
    }
  });

  it('releases manager process hooks when factory agent startup rejects', async () => {
    const baseline = {
      exit: process.listenerCount('exit'),
      sigint: process.listenerCount('SIGINT'),
      sigterm: process.listenerCount('SIGTERM'),
    };
    const start = spyOn(AcpAgent.prototype, 'start').mockRejectedValue(new Error('start rejected'));
    const stop = spyOn(AcpAgent.prototype, 'stop').mockResolvedValue();
    try {
      await expect(makeAcpReviewLLM({ cwd: process.cwd(), backend: 'claude', resolveClaudeRoute: () => ({ reason: 'teamclaude-unavailable' }) })('review prompt'))
        .rejects.toThrow('start rejected');
      expect(process.listenerCount('exit')).toBe(baseline.exit);
      expect(process.listenerCount('SIGINT')).toBe(baseline.sigint);
      expect(process.listenerCount('SIGTERM')).toBe(baseline.sigterm);
    } finally {
      start.mockRestore();
      stop.mockRestore();
    }
  });
});

describe('ACP review timeout diagnosis', () => {
  it('classifies a Grok prompt that never settles before the first tool call and stops the child', async () => {
    const events: Array<{ event: string; data?: Record<string, unknown> }> = [];
    const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: Record<string, unknown>) => {
      if (category === 'acp-review') events.push({ event, data });
    }) as never);
    const agent = reviewAgent({ backendId: 'grok' });
    const cancel = spyOn(agent, 'cancel').mockResolvedValue();
    const stop = spyOn(agent, 'stop');
    const prompt = spyOn(agent, 'prompt').mockImplementation(async () => new Promise(() => {}));
    try {
      const started = Date.now();
      await expect(makeAcpReviewLLM({ cwd: '.', backend: 'grok', timeoutMs: 40, createAgent: () => agent })('review'))
        .rejects.toThrow('ACP_REVIEW_TIMEOUT:grok:');
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(events.find(e => e.event === 'error')?.data).toMatchObject({
        backend: 'grok', provider: 'grok', phase: 'prompt', toolCalls: 0, allowed: 0,
        classification: 'pre-tool-timeout', elapsedMs: expect.any(Number), phaseElapsedMs: expect.any(Number),
      });
    } finally {
      prompt.mockRestore(); cancel.mockRestore(); stop.mockRestore(); log.mockRestore();
    }
  });

  it('rejects the timed-out review even when cancel resolves a partial prompt immediately', async () => {
    const agent = reviewAgent({ backendId: 'grok' });
    let finishPrompt: (() => void) | undefined;
    let chunkSent = false;
    agent.prompt = (async (_sid, _blocks, onUpdate) => {
      const update = onUpdate as Parameters<AcpAgent['prompt']>[2];
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial review' } } as Parameters<typeof update>[0]);
      chunkSent = true;
      return new Promise<{ stopReason: 'end_turn' }>((resolve) => {
        finishPrompt = () => resolve({ stopReason: 'end_turn' });
      });
    }) as AcpAgent['prompt'];
    agent.cancel = async () => { finishPrompt?.(); };
    await expect(makeAcpReviewLLM({ cwd: '.', backend: 'grok', timeoutMs: 30, createAgent: () => agent })('review'))
      .rejects.toThrow('ACP_REVIEW_TIMEOUT:grok:');
    expect(chunkSent).toBe(true);
  });

  it('keeps the non-Grok timeout reason and never labels it as Grok recovery', async () => {
    const agent = reviewAgent({ backendId: 'claude' });
    agent.prompt = (async () => new Promise(() => {})) as AcpAgent['prompt'];
    await expect(makeAcpReviewLLM({ cwd: '.', backend: 'claude', timeoutMs: 30, createAgent: () => agent })('review'))
      .rejects.toThrow('ACP 리뷰 타임아웃(30ms·툴콜 0·허가 0·거부 0)');
  });

  it('counts ACP tool updates once per tool ID even without a permission request', async () => {
    const events: Array<{ event: string; data?: Record<string, unknown> }> = [];
    const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: Record<string, unknown>) => {
      if (category === 'acp-review') events.push({ event, data });
    }) as never);
    try {
      await expect(makeAcpReviewLLM({ cwd: '.', backend: 'grok', timeoutMs: 40, createAgent: (opts) => {
        const agent = reviewAgent(opts);
        agent.prompt = (async (_sid, _blocks, onUpdate) => {
          const update = onUpdate as Parameters<AcpAgent['prompt']>[2];
          update({ sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'Read file', kind: 'read', status: 'in_progress' } as Parameters<typeof update>[0]);
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'read-1', status: 'completed' } as Parameters<typeof update>[0]);
          return new Promise(() => {});
        }) as AcpAgent['prompt'];
        return agent;
      } })('review')).rejects.toThrow('ACP_REVIEW_TIMEOUT:grok: 40ms·툴콜 1');
      expect(events.find(e => e.event === 'error')?.data).toMatchObject({ phase: 'prompt', toolCalls: 1, allowed: 0, classification: 'acp-timeout' });
    } finally { log.mockRestore(); }
  });

  it('does not mistake a permission request for an ACP tool call', async () => {
    const events: Array<{ event: string; data?: Record<string, unknown> }> = [];
    const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: Record<string, unknown>) => {
      if (category === 'acp-review') events.push({ event, data });
    }) as never);
    try {
      await expect(makeAcpReviewLLM({ cwd: '.', backend: 'grok', timeoutMs: 30, createAgent: (opts) => {
        const agent = reviewAgent(opts);
        agent.prompt = (async () => {
          await opts.permissionApprover?.({ title: 'Read file', kind: 'read' } as Parameters<NonNullable<AcpAgentOpts['permissionApprover']>>[0]);
          return new Promise(() => {});
        }) as AcpAgent['prompt'];
        return agent;
      } })('review')).rejects.toThrow('ACP_REVIEW_TIMEOUT:grok: 30ms·툴콜 0');
      expect(events.find(e => e.event === 'error')?.data).toMatchObject({ toolCalls: 0, allowed: 1, classification: 'pre-tool-timeout' });
    } finally { log.mockRestore(); }
  });
});

describe('ACP review capability observation', () => {
  it('records negotiated backend capabilities as separate queryable fields', async () => {
    const events: Array<{ category: string; event: string; data?: Record<string, unknown> }> = [];
    const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: Record<string, unknown>) => {
      events.push({ category, event, data });
    }) as never);
    try {
      await makeAcpReviewLLM({
        cwd: process.cwd(),
        backend: 'claude',
        createAgent: (opts) => reviewAgent(opts, unsupportedCapabilities),
      })('review prompt');
    } finally {
      log.mockRestore();
    }
    expect(events).toContainEqual({
      category: 'acp-review',
      event: 'capabilities',
      data: {
        backend: 'claude',
        protocolVersion: 1,
        image: false,
        audio: false,
        loadSession: false,
      },
    });
  });

  it('records unavailable negotiation separately from advertised unsupported capabilities', async () => {
    const events: Array<{ category: string; event: string; data?: Record<string, unknown> }> = [];
    const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: Record<string, unknown>) => {
      events.push({ category, event, data });
    }) as never);
    try {
      await makeAcpReviewLLM({
        cwd: process.cwd(), backend: 'codex',
        createAgent: (opts) => reviewAgent(opts, CODEX_APP_SERVER_CAPS),
      })('review prompt');
    } finally {
      log.mockRestore();
    }
    expect(events).toContainEqual({
      category: 'acp-review',
      event: 'capabilities',
      data: {
        backend: 'codex-app-server',
        protocolVersion: 1,
        image: true,
        audio: false,
        loadSession: true,
      },
    });
  });

  it('continues the review when capability observation fails', async () => {
    const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string) => {
      if (category === 'acp-review' && event === 'capabilities') throw new Error('sink unavailable');
    }) as never);
    try {
      await expect(makeAcpReviewLLM({
        cwd: process.cwd(),
        createAgent: (opts) => reviewAgent(opts, unsupportedCapabilities),
      })('review prompt')).resolves.toBe('');
    } finally {
      log.mockRestore();
    }
  });
});

// ─── P4b — ACP 전송층이 image ContentBlock 을 «실제로» 싣는다 (2026-08-07) ────
//
// ⛔ `#7486` 리뷰 must-fix: "ACP prompt 의 image ContentBlock 전송을 전혀 단정하지 않는다".
//   옳다 — 이 축은 「보냈나」가 전부이므로 그것을 안 물면 아무것도 안 문 것이다.
describe('ACP reviewer — 이미지 ContentBlock 전송(P4b)', () => {
  function capturingAgent(caps: ElanousCapabilities | undefined, sink: { blocks?: unknown[] }): AcpAgent {
    return {
      start: async () => { if (caps) { /* codex 계열은 광고를 getCapabilities 로만 낸다 */ } },
      getCapabilities: () => caps ?? null,
      newSession: async () => 'session-1',
      selectSessionModel: async () => null,
      prompt: async (_sid: string, blocks: unknown[]) => { sink.blocks = blocks; return { stopReason: 'end_turn' }; },
      stop: async () => {},
      cancel: async () => {},
    } as unknown as AcpAgent;
  }

  it('백엔드가 image 를 광고하면 별도 image 블록으로 싣는다', async () => {
    const sink: { blocks?: unknown[] } = {};
    await makeAcpReviewLLM({
      cwd: process.cwd(), backend: 'codex-app-server', timeoutMs: 5_000,
      createAgent: () => capturingAgent(CODEX_APP_SERVER_CAPS, sink),
    })('review prompt', [{ label: 'shot.png', mimeType: 'image/png', data: 'QUJD' }]);
    expect(sink.blocks).toHaveLength(2);
    expect((sink.blocks as Array<{ type: string }>)[0]!.type).toBe('text');
    expect((sink.blocks as Array<Record<string, unknown>>)[1]).toEqual({ type: 'image', mimeType: 'image/png', data: 'QUJD' });
  });

  it('⛔ 광고가 없으면 «안 보낸다» — 보내 봐야 거절이 훨씬 읽기 어려운 자리에서 난다', async () => {
    const sink: { blocks?: unknown[] } = {};
    await makeAcpReviewLLM({
      cwd: process.cwd(), backend: 'codex-app-server', timeoutMs: 5_000,
      createAgent: () => capturingAgent(undefined, sink),
    })('review prompt', [{ label: 'shot.png', mimeType: 'image/png', data: 'QUJD' }]);
    expect(sink.blocks).toHaveLength(1);
    expect((sink.blocks as Array<{ type: string }>)[0]!.type).toBe('text');
  });
});

// ─── P4b — 지연 로드 래퍼가 images 를 «떨어뜨리지 않는다» (#7486 범인) ────────
describe('makeLazyAcpReviewLLM — 인자 보존', () => {
  it('두 번째 인자(images)를 그대로 안쪽으로 넘긴다', async () => {
    let seen: unknown = 'unset';
    let loads = 0;
    const llm = makeLazyAcpReviewLLM({ cwd: '.', backend: 'codex-app-server' }, async () => {
      loads += 1;
      return () => async (_p: string, images?: readonly ReviewImage[]) => { seen = images; return 'ok'; };
    });
    await llm('p', [{ label: 'a.png', mimeType: 'image/png', data: 'QUJD' }]);
    expect(seen).toEqual([{ label: 'a.png', mimeType: 'image/png', data: 'QUJD' }]);
    // ⭐ 지연 로드는 «한 번»만 — 매 호출마다 import 하면 리뷰가 느려지고 심이 새로 생긴다.
    await llm('p2');
    expect(loads).toBe(1);
    expect(seen).toBeUndefined();
  });
});

// ─── 「여기를 보라」고 말한 자리에 답이 있다 (#7495) ──────────────────────────
describe('makeAcpReviewLLM — 백엔드 해석 실패 관측', () => {
  it('없는 백엔드 id 면 acp-review/error 에 «이름을 댄» 이유가 남고 던진다', async () => {
    const events: Array<{ category: string; event: string; data?: Record<string, unknown> }> = [];
    const log = spyOn(debug, 'log').mockImplementation(((c: string, e: string, d?: Record<string, unknown>) => {
      events.push({ category: c, event: e, data: d });
    }) as unknown as typeof debug.log);
    try {
      await expect(makeAcpReviewLLM({ cwd: '.', backend: 'claude-code' })('p')).rejects.toThrow(/Unknown ACP backend/);
    } finally {
      log.mockRestore();
    }
    const failure = events.find((x) => x.category === 'acp-review' && x.event === 'error');
    // ⛔ 이 단언이 없으면 관측을 다시 try 밖으로 빼도 아무것도 안 깨진다(#7495 리뷰 must-fix).
    expect(failure).toBeDefined();
    expect(String(failure!.data?.message)).toContain('Unknown ACP backend "claude-code"');
    // ⭐ 「있는 값」도 같이 알려 주는지 문다 — METHOD v13 ⑴ 이 요구하는 절반이다.
    expect(String(failure!.data?.message)).toContain('codex-app-server');
    expect(failure!.data?.stage).toBe('resolve-backend');
    // ⭐ 계측 «필드»도 문다 — stage·message 만 보면 나머지가 사라져도 통과한다(#7495 should-fix).
    expect(failure!.data?.requestedBackend).toBe('claude-code');
    expect(failure!.data?.backend).toBe('claude-code');
  });
});

// ACP-REVIEW-VIA-TEAMCLAUDE (0.2.35 · 대표 10-21 «리뷰도 cct(teamclaude) 버전으로 acp claude»).
//   `--acp-backend claude` 리뷰는 ANTHROPIC_BASE_URL 을 스스로 넣지 않아 teamclaude(계정 회전)를 안 거쳤다.
//   두 갈래: teamclaude 가 base-url 을 주면 자식 env 에 들어가고, 없으면 종전 경로(맨 claude 로그인) 그대로.
describe('ACP claude review routes through teamclaude', () => {
  const BASE = 'http://localhost:3456';
  function captureRouteLog() {
    const events: Array<{ category: string; event: string; data?: Record<string, unknown> }> = [];
    const log = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: Record<string, unknown>) => {
      events.push({ category, event, data });
    }) as never);
    return { events, log };
  }

  it('teamclaude base-url → the ACP child env carries ANTHROPIC_BASE_URL and claude-route says viaTeamclaude', async () => {
    const route = resolveTeamclaudeReviewRoute({ PATH: '/bin', ANTHROPIC_API_KEY: 'key' },
      () => ({ status: 0, stdout: `export ANTHROPIC_BASE_URL=${BASE}\nexport ANTHROPIC_API_KEY=proxy-secret\n` }));
    let created: AcpAgentOpts | undefined;
    const { events, log } = captureRouteLog();
    try {
      await makeAcpReviewLLM({
        cwd: process.cwd(), backend: 'claude',
        resolveClaudeRoute: () => route,
        createAgent: (opts) => { created = opts; return reviewAgent(opts); },
      })('review');
    } finally { log.mockRestore(); }
    expect(route.spawn).toBeDefined();
    expect(created?.env?.ANTHROPIC_BASE_URL).toBe(BASE);
    // The billing scrub still applies: no API key reaches the subscription child, and the proxy key is never read.
    expect(created?.env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(created?.backendSpec?.command).toBe(getAcpBackend('claude').command);
    expect(events).toContainEqual({ category: 'review.acp', event: 'claude-route',
      data: { viaTeamclaude: true, baseUrlSet: true, timeoutSec: 600, reason: 'teamclaude-base-url' } });
  });

  it('teamclaude absent → the prior path (no backendSpec, no env) and claude-route says not viaTeamclaude', async () => {
    let created: AcpAgentOpts | undefined;
    const { events, log } = captureRouteLog();
    try {
      await makeAcpReviewLLM({
        cwd: process.cwd(), backend: 'claude', timeoutMs: 120_000,
        resolveClaudeRoute: () => ({ reason: 'teamclaude-unavailable' }),
        createAgent: (opts) => { created = opts; return reviewAgent(opts); },
      })('review');
    } finally { log.mockRestore(); }
    expect(created).toBeDefined();
    expect(created?.backendSpec).toBeUndefined();
    expect(created?.env).toBeUndefined();
    expect(events).toContainEqual({ category: 'review.acp', event: 'claude-route',
      data: { viaTeamclaude: false, baseUrlSet: false, timeoutSec: 120, reason: 'teamclaude-unavailable' } });
  });

  it('a non-claude backend never probes teamclaude', async () => {
    let probed = false;
    await makeAcpReviewLLM({
      cwd: process.cwd(), backend: 'codex',
      resolveClaudeRoute: () => { probed = true; return { reason: 'teamclaude-unavailable' }; },
      createAgent: (opts) => reviewAgent(opts),
    })('review');
    expect(probed).toBe(false);
  });

  it('defaults tool-heavy Claude and agy ACP reviews to 600 seconds', () => {
    expect(defaultAcpReviewTimeoutSec('claude')).toBe(600);
    expect(defaultAcpReviewTimeoutSec('cc')).toBe(600);
    expect(defaultAcpReviewTimeoutSec('agy')).toBe(600);
    expect(defaultAcpReviewTimeoutSec('codex')).toBe(300);
    expect(defaultAcpReviewTimeoutSec('grok')).toBe(300);
  });

  it('the production resolver runs the real `teamclaude env --no-mitm` (fake-bin) and reads only the base-url line', async () => {
    await withFakeBins({ teamclaude: { stdout: `export ANTHROPIC_BASE_URL=${BASE}\nexport ANTHROPIC_API_KEY=proxy-secret\n` } }, async (fakeBins) => {
      const route = resolveTeamclaudeReviewRoute({ ...fakeBins.env, ANTHROPIC_API_KEY: 'key' });
      expect(route.reason).toBe('teamclaude-base-url');
      expect(route.spawn?.env.ANTHROPIC_BASE_URL).toBe(BASE);
      expect(route.spawn?.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(fakeBins.calls().map((c) => c.argv)).toEqual([['env', '--no-mitm'], ['status', '--json']]);
    });
  });

  it('a base URL whose proxy is down (status --json ≠ 0) is not a route · a pinned account home skips the proxy', () => {
    const calls: string[][] = [];
    const down = resolveTeamclaudeReviewRoute({ PATH: '/bin' }, (_c, args) => { calls.push(args); return args[0] === 'env' ? { status: 0, stdout: `export ANTHROPIC_BASE_URL=${BASE}\n` } : { status: 1, stdout: '' }; });
    expect(down).toEqual({ reason: 'teamclaude-proxy-down', exit: 1 });
    expect(calls).toEqual([['env', '--no-mitm'], ['status', '--json']]);
    expect(resolveTeamclaudeReviewRoute({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/h/.claude-second' }, () => { throw new Error('must not probe'); }))
      .toEqual({ reason: 'account-home-pinned' });
  });

  it('the production resolver falls back when teamclaude is missing or prints no base-url', async () => {
    await withFakeBins({ teamclaude: { exitCode: 1 } }, async (fakeBins) => {
      expect(resolveTeamclaudeReviewRoute(fakeBins.env)).toEqual({ reason: 'teamclaude-no-base-url', exit: 1 });
    });
    await withFakeBins({ teamclaude: { stdout: 'no url here\n' } }, async (fakeBins) => {
      expect(resolveTeamclaudeReviewRoute(fakeBins.env)).toEqual({ reason: 'teamclaude-no-base-url', exit: 0 });
    });
    const empty = mkdtempSync(join(tmpdir(), 'no-teamclaude-'));
    try {
      expect(resolveTeamclaudeReviewRoute({ PATH: empty }).reason).toBe('teamclaude-unavailable');
    } finally { rmSync(empty, { recursive: true, force: true }); }
  });
});

// REVIEW-NO-SILENT-GLM-FALLBACK (#38337) — claude-acp results carried `respondedModel: null`.
describe('ACP reviewer reports the responding model', () => {
  it('after a completed turn: the session current model, else the picked alias; never on failure', async () => {
    // 출처: #38337 — fixture deadline only; every fake agent below answers (or refuses) immediately.
    const turn = { timeoutMs: 1_000 };
    const seen: Array<[string, string | undefined]> = [];
    const onResolved = (provider: string, model: string | undefined) => { seen.push([provider, model]); };
    const withState = reviewAgent({ backendId: 'claude' });
    (withState as unknown as { getSessionModels: () => unknown }).getSessionModels = () => ({ currentModelId: 'claude-opus-4-5', availableModels: [] });
    await makeAcpReviewLLM({ cwd: '.', backend: 'claude', model: 'opus', ...turn, createAgent: () => withState, onResolved })('review');
    expect(seen).toEqual([['acp:claude', 'claude-opus-4-5']]);

    const pickedOnly = reviewAgent({ backendId: 'claude' });
    pickedOnly.selectSessionModel = (async () => ({ modelId: 'opus', name: 'Opus' })) as AcpAgent['selectSessionModel'];
    await makeAcpReviewLLM({ cwd: '.', backend: 'claude', model: 'opus', ...turn, createAgent: () => pickedOnly, onResolved })('review');
    expect(seen.at(-1)).toEqual(['acp:claude', 'opus']);

    const silent = reviewAgent({ backendId: 'claude' });
    await makeAcpReviewLLM({ cwd: '.', backend: 'claude', ...turn, createAgent: () => silent, onResolved })('review');
    expect(seen.at(-1)).toEqual(['acp:claude', undefined]);

    const refused = reviewAgent({ backendId: 'claude' });
    refused.start = (async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:443'); }) as AcpAgent['start'];
    const before = seen.length;
    await expect(makeAcpReviewLLM({ cwd: '.', backend: 'claude', ...turn, createAgent: () => refused, onResolved })('review'))
      .rejects.toThrow('ECONNREFUSED');
    expect(seen).toHaveLength(before);
  });

  it('uses the selected model when session state still reports the generic default sentinel', async () => {
    const turn = { timeoutMs: 1_000 };
    const seen: Array<[string, string | undefined]> = [];
    const agent = reviewAgent({ backendId: 'claude' });
    const selected: Array<[string, string]> = [];
    agent.selectSessionModel = (async (sessionId: string, model: string) => {
      selected.push([sessionId, model]);
      return { modelId: model, name: model };
    }) as AcpAgent['selectSessionModel'];
    (agent as unknown as { getSessionModels: () => unknown }).getSessionModels = () => ({ currentModelId: 'default', availableModels: [] });

    await makeAcpReviewLLM({ cwd: '.', backend: 'claude', model: 'claude-opus-4-5', ...turn,
      createAgent: () => agent, onResolved: (provider, model) => { seen.push([provider, model]); } })('review');

    expect(selected).toEqual([['session-1', 'claude-opus-4-5']]);
    expect(seen).toEqual([['acp:claude', 'claude-opus-4-5']]);
  });
});

describe('ACP-BIN-RESOLVE — installed node_modules/.bin resolution, PATH/configured regressions, and missing vs non-executable distinction', () => {
  const claudeSpec = getAcpBackend('claude');

  it('resolves executable installed node_modules/.bin/claude-agent-acp even when absent from PATH', () => {
    const root = mkdtempSync(join(tmpdir(), 'acp-bin-nm-'));
    try {
      const nmBinDir = join(root, 'node_modules', '.bin');
      mkdirSync(nmBinDir, { recursive: true });
      const binPath = join(nmBinDir, claudeSpec.command);
      writeFileSync(binPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const emptyPathDir = join(root, 'empty-path');
      mkdirSync(emptyPathDir);

      const resolved = resolveAcpBinPath(claudeSpec, {
        configuredPath: null,
        cwd: root,
        installRoots: [root],
        env: { PATH: emptyPathDir },
      });
      expect(resolved).toMatchObject({ ok: true, path: binPath, status: 'installed-node-modules', reason: 'default' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('distinguishes missing vs non-executable binaries across installed node_modules/.bin, PATH, and explicit config', async () => {
    const root = mkdtempSync(join(tmpdir(), 'acp-bin-blocked-'));
    try {
      const emptyDir = join(root, 'empty');
      const pathDir = join(root, 'path-bin');
      const nmDir = join(root, 'pkg', 'node_modules', '.bin');
      mkdirSync(emptyDir, { recursive: true });
      mkdirSync(pathDir, { recursive: true });
      mkdirSync(nmDir, { recursive: true });

      // 1. Missing everywhere -> binary-missing.
      const missing = resolveAcpBinPath(claudeSpec, {
        configuredPath: null,
        installRoots: [join(root, 'pkg')],
        env: { PATH: emptyDir },
      });
      expect(missing).toMatchObject({ ok: false, status: 'binary-missing', reason: 'default' });

      // 2. Present in node_modules/.bin but mode 0o644 (not executable) -> binary-not-executable.
      const nonExecPath = join(nmDir, claudeSpec.command);
      writeFileSync(nonExecPath, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
      chmodSync(nonExecPath, 0o644);
      const nonExec = resolveAcpBinPath(claudeSpec, {
        configuredPath: null,
        installRoots: [join(root, 'pkg')],
        env: { PATH: emptyDir },
      });
      expect(nonExec).toMatchObject({
        ok: false,
        status: 'binary-not-executable',
        nonExecutableCandidates: [nonExecPath],
      });

      // 3. PATH fallback regression: executable in PATH succeeds when installed node_modules/.bin is not executable.
      const pathBin = join(pathDir, claudeSpec.command);
      writeFileSync(pathBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const fromPath = resolveAcpBinPath(claudeSpec, {
        configuredPath: null,
        installRoots: [join(root, 'pkg')],
        env: { PATH: pathDir },
      });
      expect(fromPath).toMatchObject({ ok: true, path: pathBin, status: 'path', reason: 'default' });

      // 4. Explicit configuredPath regressions: executable, missing, non-executable.
      const customExec = join(root, 'custom-exec');
      const customNonExec = join(root, 'custom-non-exec');
      writeFileSync(customExec, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      writeFileSync(customNonExec, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
      chmodSync(customNonExec, 0o644);
      expect(resolveAcpBinPath(claudeSpec, { configuredPath: customExec })).toMatchObject({
        ok: true, path: customExec, status: 'configured', reason: 'configured',
      });
      expect(resolveAcpBinPath(claudeSpec, { configuredPath: join(root, 'does-not-exist') })).toMatchObject({
        ok: false, status: 'configured-missing', reason: 'configured-missing',
      });
      expect(resolveAcpBinPath(claudeSpec, { configuredPath: customNonExec })).toMatchObject({
        ok: false, status: 'configured-not-executable', reason: 'configured-missing',
      });

      // 5. Real AcpAgent.start() fails closed with explicit ACP_BIN_BLOCKED error without custom spawnChild.
      const blockedAgent = new AcpAgent({
        backendId: 'claude',
        cwd: root,
        backendSpec: { ...claudeSpec, command: customNonExec },
        env: { PATH: emptyDir },
      });
      await expect(blockedAgent.start()).rejects.toThrow('ACP_BIN_BLOCKED(binary-not-executable)');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

it('stops an agy initialize stall after the five-second probe without opening a review session', async () => {
  const agent = reviewAgent({ backendId: 'agy' });
  const start = spyOn(agent, 'start').mockImplementation(() => new Promise(() => {}));
  const session = spyOn(agent, 'newSession');
  const stop = spyOn(agent, 'stop');

  await expect(makeAcpReviewLLM({ cwd: '.', backend: 'agy', createAgent: () => agent })('review'))
    .rejects.toThrow('ACP handshake timeout (5000ms)');
  expect(start.mock.calls[0]?.[0]?.aborted).toBe(true);
  expect(session).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledTimes(1);
}, 10_000); // 출처: AGY-EXEC-HANG five-second deadline plus test-runner headroom.

// REVIEW-POOL-NO-VERDICT (12-13 measured: claude-acp 52 turns/24h `stopReason=error` · 0 chars → folded into «no-verdict-line»).
describe('ACP reviewer — an empty turn the agent stopped is the reviewer\'s failure (REVIEW-POOL-NO-VERDICT)', () => {
  const agentStopping = (stopReason: string, chunk = ''): AcpAgent => ({
    start: async () => {}, getCapabilities: () => null, newSession: async () => 'session-1', selectSessionModel: async () => null,
    prompt: async (_sid: string, _blocks: unknown[], onUpdate: (u: unknown) => void) => {
      if (chunk) onUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } });
      return { stopReason };
    },
    stop: async () => {}, cancel: async () => {},
  } as unknown as AcpAgent);
  const run = (agent: AcpAgent) => makeAcpReviewLLM({ cwd: process.cwd(), backend: 'claude', timeoutMs: 5_000, createAgent: () => agent })('review prompt');

  it('stopReason=error with no text throws acp-stop:error (not an empty answer)', async () => {
    await expect(run(agentStopping('error'))).rejects.toThrow(/^acp-stop:error: claude ended the turn with no text/u);
  });
  it('end_turn with no text stays an empty answer (the verdict parser names it)', async () => {
    expect(await run(agentStopping('end_turn'))).toBe('');
  });
  it('a stopped turn that did answer keeps its text', async () => {
    expect(await run(agentStopping('max_tokens', 'VERDICT: WARN'))).toBe('VERDICT: WARN');
  });
});
