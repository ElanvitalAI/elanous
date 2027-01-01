import { browserChatApproval } from '../browser-shared/browser-chat-approval.js';
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getUserConfig, resetUserConfig } from '../user-config.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import * as acp from '@agentclientprotocol/sdk';
import { createInProcessAcpBridge } from '../tui-client/acp-transport-local.js';
import type { AcpTransportServer } from './transport/index.js';
import { acpApprovalGatedDispatch } from './core-turn-bridge.js';
import { createCodexApprovalAdapter } from './codex-approval-adapter.js';
import { toolPermissionOptions } from './approval-options.js';
import { canLose } from './ask-in-words.js';
import { answerCodexApprovalQuestion } from './turn-runner.js';
import { createAcpSessionApprovalPolicy, acpToolDenialResult, requiresAcpToolApproval } from './tool-approval.js';
import {
  DEFAULT_APPROVAL_TIMEOUT_MS,
  runAcpServer,
  type AcpTurnContext,
  type AcpApprovalDecision,
  type AcpToolDenialReason,
} from './server.js';

const request = (toolName: string) => ({ toolCallId: 'call-1', toolName, toolArgs: { path: 'file.txt' } });

async function withAcpClient(
  config: Record<string, unknown>,
  runTurn: NonNullable<NonNullable<Parameters<typeof runAcpServer>[0]>['runTurn']>,
  requestPermission: (req: { toolCall: { title?: string }; options: readonly { optionId: string }[] }) => Promise<unknown>,
  prompts = 1,
  promptMeta?: Record<string, unknown>,
  behind?: Record<string, unknown>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'acp-approval-'));
  const prior = process.env.XDG_CONFIG_HOME;
  mkdirSync(join(root, 'elanous'));
  writeFileSync(join(root, 'elanous', 'config.json'), JSON.stringify(config));
  process.env.XDG_CONFIG_HOME = root;
  setElanousConfigDir(join(root, 'elanous'));
  resetUserConfig();
  const abort = new AbortController();
  const bridge = createInProcessAcpBridge();
  try {
    const server = runAcpServer({
      shutdownSignal: abort.signal,
      transportFactory: async (onConnection): Promise<AcpTransportServer> => {
        void onConnection({
          readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'approval-config',
          close: async () => { try { await bridge.a.writable.close(); } catch {} },
        });
        return { kind: 'in-process', address: 'test://approval-config', close: async () => {} };
      },
      runTurn,
    });
    const client = acp.client({ name: 'test' })
      .onNotification(acp.methods.client.session.update, () => {})
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => requestPermission(params as never) as never)
      .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    try {
      await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: '/tmp', mcpServers: [] });
      const second = behind && new Promise(resolve => setTimeout(resolve, 20)).then(() => // the first turn is asking by then
        client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'behind' }], _meta: behind }));
      for (let i = 0; i < prompts; i++) {
        await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: `turn ${i}` }], ...(promptMeta ? { _meta: promptMeta } : {}) });
      }
      await second;
    } finally {
      abort.abort();
      try { await bridge.b.writable.close(); } catch {}
      try { await bridge.a.writable.close(); } catch {}
      await server;
    }
  } finally {
    if (prior === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prior;
    resetElanousConfigDir();
    resetUserConfig();
    rmSync(root, { recursive: true, force: true });
  }
}

test('attended chat writes the page after approval five minutes later', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acp-late-page-'));
  const page = join(root, 'index.html');
  const originalSetTimeout = globalThis.setTimeout;
  const elapsedTimers: Array<() => void> = [];
  globalThis.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
    if (typeof callback === 'function' && typeof delay === 'number' && delay <= 300_000 && delay >= 60_000) {
      elapsedTimers.push(() => callback(...args));
      return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
    }
    return originalSetTimeout(callback, delay, ...args);
  }) as typeof setTimeout;
  try {
    await withAcpClient({}, async (ctx) => {
      const dispatch = acpApprovalGatedDispatch(ctx, async () => {
        writeFileSync(page, '<h1>Cafe</h1>');
        return 'written';
      }, new AbortController().signal);
      expect(await dispatch('Write', { path: page }, { callId: 'page' })).toBe('written');
      await ctx.push('Page complete');
    }, async (permission) => {
      expect(existsSync(page)).toBe(false);
      for (const expire of elapsedTimers) expire();
      await Promise.resolve(); await Promise.resolve();
      return { outcome: { outcome: 'selected', optionId: permission.options[0]!.optionId } };
    }, 1, { elanous: { chatWidgets: true } });
    expect(readFileSync(page, 'utf8')).toBe('<h1>Cafe</h1>');
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a scheduled turn behind an unanswered question starts after the ordinary deadline; a person behind it waits', async () => {
  const chat = { elanous: { chatWidgets: true } }, realSetTimeout = globalThis.setTimeout;
  for (const [behind, deadlines] of [[{ ...chat, input_source: { kind: 'scheduled' } }, 1], [chat, 0]] as const) {
    let asked = 0;
    const ran: string[] = [];
    globalThis.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay !== 60_000 || typeof callback !== 'function') return realSetTimeout(callback, delay, ...args);
      asked++;
      return realSetTimeout(callback, 1);
    }) as typeof setTimeout;
    try {
      await withAcpClient({}, async (ctx) => {
        const text = ctx.userText;
        if (text.includes('behind')) { ran.push('behind'); return; }
        const answer = await ctx.approveTool!(request('Write'));
        ran.push(answer.allowed ? 'allowed' : 'timeout');
      }, async (permission) => {
        if (deadlines) return new Promise(() => {});
        await new Promise(resolve => realSetTimeout(resolve, 80)); // the person answers after the other message has come
        return { outcome: { outcome: 'selected', optionId: permission.options[0]!.optionId } };
      }, 1, chat, behind);
    } finally { globalThis.setTimeout = realSetTimeout; }
    expect([ran, asked]).toEqual([deadlines ? ['timeout', 'behind'] : ['allowed', 'behind'], deadlines]);
  }
});

test('tool-started work keeps its short timeout even with chat metadata', async () => {
  let allowed = true;
  await withAcpClient({ acp: { toolApproval: { timeoutMs: 1500 } } }, async (ctx) => {
    const result = await ctx.approveTool!(request('Write'));
    allowed = result.allowed;
    expect(result).toEqual({ allowed: false, reason: 'timeout' });
  }, async () => new Promise(() => {}), 1, { elanous: { chatWidgets: true }, input_source: { kind: 'llm-tool' } });
  expect(allowed).toBe(false);
});

test('attended chat honors a person-configured approval deadline and denies without running when it expires', async () => {
  let ran = false;
  let seenTimeoutMeta: unknown;
  await withAcpClient({ acp: { toolApproval: { timeoutMs: 150 } } }, async (ctx) => {
    const dispatch = acpApprovalGatedDispatch(ctx, async () => {
      ran = true;
      return 'ran';
    }, new AbortController().signal);
    const result = await dispatch('Write', { path: 'x.txt' }, { callId: 'bounded' });
    expect(JSON.stringify(result)).toContain('approval-timeout');
  }, async (permission) => {
    seenTimeoutMeta = ((permission as unknown as { _meta?: { elanousApprovalTimeoutMs?: unknown } })._meta)?.elanousApprovalTimeoutMs;
    return new Promise(() => {});
  }, 1, { elanous: { chatWidgets: true } });
  expect(seenTimeoutMeta).toBe(150);
  expect(ran).toBe(false);
});

describe('ACP session tool approval policy', () => {
  test('read tools are not asked; write, edit, patch and shell tools are', async () => {
    const policy = createAcpSessionApprovalPolicy();
    let prompts = 0;
    const approver: AcpTurnContext['requestApproval'] = async () => {
      prompts++;
      return 'allow-once';
    };
    for (const name of ['Read', 'Grep', 'Glob', 'WebSearch', 'Plan', 'AskUserQuestion', 'functions.Read']) {
      expect(requiresAcpToolApproval(name)).toBe(false);
      expect(await policy.resolve('session-a', request(name), approver)).toEqual({ allowed: true });
    }
    expect(prompts).toBe(0);
    for (const name of ['Write', 'Edit', 'MultiEdit', 'ApplyPatch', 'Bash', 'PtyShellStart', 'functions.Write', 'codex exec']) {
      expect(requiresAcpToolApproval(name)).toBe(true);
      expect(await policy.resolve('session-a', request(name), approver)).toEqual({ allowed: true });
    }
    expect(prompts).toBe(8);
  });

  test('allow-always persists for the exact tool in the same ACP session only', async () => {
    const policy = createAcpSessionApprovalPolicy();
    const prompts: string[] = [];
    const approver: AcpTurnContext['requestApproval'] = async ({ toolName }) => {
      prompts.push(toolName);
      return 'allow-always';
    };
    expect(await policy.resolve('session-a', request('PtyShellSend'), approver)).toEqual({ allowed: true });
    expect(await policy.resolve('session-a', request('PtyShellSend'), approver)).toEqual({ allowed: true });
    expect(await policy.resolve('session-a', request('WebTerminalInput'), approver)).toEqual({ allowed: true });
    expect(await policy.resolve('session-b', request('PtyShellSend'), approver)).toEqual({ allowed: true });
    expect(prompts).toEqual(['PtyShellSend', 'WebTerminalInput', 'PtyShellSend']);
    policy.clearSession('session-a');
    expect(await policy.resolve('session-a', request('PtyShellSend'), approver)).toEqual({ allowed: true });
    expect(prompts).toEqual(['PtyShellSend', 'WebTerminalInput', 'PtyShellSend', 'PtyShellSend']);
  });

  test('one file, several, a folder, a move over a file: never offered «always», asked each time even when it was answered', async () => {
    const policy = createAcpSessionApprovalPolicy();
    let asked = 0;
    const always: AcpTurnContext['requestApproval'] = async () => { asked++; return 'allow-always'; };
    const bash = (command: string) => ({ toolCallId: 'call-1', toolName: 'Bash', toolArgs: { command } });
    // A harmless write was allowed «always» before; that opens no delete.
    expect(await policy.resolve('s', bash('mkdir a'), always)).toEqual({ allowed: true });
    expect(await policy.resolve('s', bash('mkdir b'), always)).toEqual({ allowed: true });
    expect(asked).toBe(1);
    for (const command of ['rm old.txt', 'rm a.txt b.txt', 'rm -rf build', 'mv new.txt old.txt']) {
      const before = asked;
      for (let i = 0; i < 2; i++) await policy.resolve('s', bash(command), always);
      expect([command, asked - before]).toEqual([command, 2]);
      const offered = toolPermissionOptions('call-1', 'Bash', 'en', canLose('Bash', { command }), { command }).map((o) => o.kind);
      expect([command, offered]).toEqual([command, ['allow_once', 'reject_once']]);
    }
  });

  test('a pending allow-always cannot reinstate a cleared session grant', async () => {
    const policy = createAcpSessionApprovalPolicy();
    let reply!: (decision: AcpApprovalDecision) => void;
    const pending = policy.resolve('s', request('Write'), () => new Promise((resolve) => { reply = resolve; }));
    policy.clearSession('s');
    reply('allow-always');
    expect(await pending).toEqual({ allowed: false, reason: 'cancelled' });
    expect(await policy.resolve('s', request('Write'), async () => 'deny-once'))
      .toEqual({ allowed: false, reason: 'rejected' });
  });

  test('allow-once never persists; every rejection, cancellation, timeout and approver error denies', async () => {
    const policy = createAcpSessionApprovalPolicy();
    let prompts = 0;
    const once: AcpTurnContext['requestApproval'] = async () => {
      prompts++;
      return 'allow-once';
    };
    expect(await policy.resolve('s', request('Bash'), once)).toEqual({ allowed: true });
    expect(await policy.resolve('s', request('Bash'), once)).toEqual({ allowed: true });
    expect(prompts).toBe(2);
    const expected: Array<[AcpApprovalDecision, AcpToolDenialReason]> = [
      ['deny-once', 'rejected'], ['deny-always', 'rejected'], ['cancelled', 'cancelled'], ['timeout', 'timeout'],
    ];
    for (const [decision, reason] of expected) {
      expect(await policy.resolve('s', request('Bash'), async () => decision))
        .toEqual({ allowed: false, reason });
    }
    expect(await policy.resolve('s', request('Bash'), async () => { throw new Error('transport closed'); }))
      .toEqual({ allowed: false, reason: 'error' });
    expect(await policy.resolve('s', request('Bash'), once)).toEqual({ allowed: true });
    expect(prompts).toBe(3);
  });

  test('core-turn dispatcher does not run denied, timed-out or cancelled tools and says why', async () => {
    const executed: string[] = [];
    const abort = new AbortController();
    const turn = {
      isAborted: () => abort.signal.aborted,
      approveTool: async ({ toolName }: { toolName: string }) => (
        toolName === 'Read' ? { allowed: true }
          : toolName === 'Bash' ? { allowed: false, reason: 'timeout' }
            : { allowed: false, reason: 'rejected' }),
    } as unknown as AcpTurnContext;
    const dispatch = acpApprovalGatedDispatch(turn, async (name) => {
      executed.push(name);
      return 'executed';
    }, abort.signal);
    const rejected = await dispatch('Write', {}, { callId: '1' }) as { error: string };
    expect(rejected.error).toBe('Write: 사람이 이 호출을 거절했다. 같은 턴에서 같은 도구를 다시 요청하지 말고, 이유를 묻거나 다른 길을 제안하라 — 실행하지 않았다 (tool not run: approval rejected)');
    const timedOut = await dispatch('Bash', {}, { callId: '2' }) as { error: string };
    expect(timedOut.error).toContain('답이 없었다');
    expect(await dispatch('Read', {}, { callId: '3' })).toBe('executed');
    abort.abort();
    expect((await dispatch('Read', {}, { callId: '4' }) as { error: string }).error).toContain('취소');
    expect(executed).toEqual(['Read']);
  });

  test('same-turn rejection skips only the rejected tool; next turn asks again', async () => {
    const policy = createAcpSessionApprovalPolicy();
    const denied = new Set<string>();
    const executed: string[] = [];
    const asked: string[] = [];
    const approver: AcpTurnContext['requestApproval'] = async ({ toolName }) => {
      asked.push(toolName);
      return 'deny-once';
    };
    const turn = {
      isAborted: () => false,
      approveTool: (req: ReturnType<typeof request>) => policy.resolve('s', req, approver, denied),
    } as unknown as AcpTurnContext;
    const dispatch = acpApprovalGatedDispatch(turn, async (name) => {
      executed.push(name);
      return 'executed';
    }, new AbortController().signal);
    expect((await dispatch('Bash', {}, { callId: '1' }) as { error: string }).error).toContain('다시 요청하지 말고');
    expect(asked).toEqual(['Bash']);
    expect((await dispatch('Bash', {}, { callId: '2' }) as { error: string }).error).toContain('다시 요청하지 말고');
    expect(asked).toEqual(['Bash']);
    expect((await dispatch('Write', {}, { callId: '3' }) as { error: string }).error).toContain('실행하지 않았다');
    expect(asked).toEqual(['Bash', 'Write']);
    expect(executed).toEqual([]);
    expect(await policy.resolve('s', request('Bash'), approver, new Set())).toEqual({ allowed: false, reason: 'rejected' });
    expect(asked).toEqual(['Bash', 'Write', 'Bash']);
  });

  test('concurrent same-turn calls to one tool open one sheet; the second sees the first denial (round 1 should-fix)', async () => {
    const policy = createAcpSessionApprovalPolicy();
    const denied = new Set<string>();
    let asks = 0;
    let answer!: () => void;
    const approver: AcpTurnContext['requestApproval'] = () => {
      asks++;
      return new Promise((done) => { answer = () => done('deny-once'); });
    };
    const first = policy.resolve('s', request('Bash'), approver, denied);
    const second = policy.resolve('s', request('Bash'), approver, denied);
    const other = policy.resolve('s', request('Write'), async () => { asks++; return 'allow-once'; }, denied);
    await Promise.resolve();
    await Promise.resolve();
    expect(asks).toBe(2); // Bash once (second is waiting) + Write, which is a different tool and not held back.
    answer();
    expect(await first).toEqual({ allowed: false, reason: 'rejected' });
    expect(await second).toEqual({ allowed: false, reason: 'rejected' });
    expect(await other).toEqual({ allowed: true });
    expect(asks).toBe(2);
  });

  test('concurrent same-turn calls after a timeout still ask again (timeout is not a denial)', async () => {
    const policy = createAcpSessionApprovalPolicy();
    const denied = new Set<string>();
    let asks = 0;
    const approver: AcpTurnContext['requestApproval'] = async () => { asks++; return 'timeout'; };
    const [a, b] = await Promise.all([
      policy.resolve('s', request('Bash'), approver, denied),
      policy.resolve('s', request('Bash'), approver, denied),
    ]);
    expect(a).toEqual({ allowed: false, reason: 'timeout' });
    expect(b).toEqual({ allowed: false, reason: 'timeout' });
    expect(asks).toBe(2);
  });

  test('timeout and cancellation can be asked again within the same turn; denial text keeps other reasons unchanged', async () => {
    const policy = createAcpSessionApprovalPolicy();
    const denied = new Set<string>();
    let asks = 0;
    for (const decision of ['timeout', 'cancelled'] as const) {
      for (let i = 0; i < 2; i++) {
        expect(await policy.resolve('s', request('Bash'), async () => { asks++; return decision; }, denied))
          .toEqual({ allowed: false, reason: decision });
      }
    }
    expect(asks).toBe(4);
    expect(denied.size).toBe(0);
    expect(acpToolDenialResult('Bash', 'timeout').error)
      .toBe('Bash: 사람의 답이 없었다(시한 초과) — 실행하지 않았다. 사용자에게 한 줄로 알려라 (tool not run: approval timeout)');
    expect(acpToolDenialResult('Bash', 'cancelled').error)
      .toBe('Bash: 승인 요청이 취소됐다 — 실행하지 않았다 (tool not run: approval cancelled)');
    expect(acpToolDenialResult('Bash', 'error').error)
      .toBe('Bash: 승인을 받지 못했다 — 실행하지 않았다 (tool not run: approval error)');
  });

  test('without a session gate (in-process TUI) the dispatcher is passed through untouched', () => {
    const dispatchTool = async () => 'executed';
    const turn = { isAborted: () => false } as unknown as AcpTurnContext;
    expect(acpApprovalGatedDispatch(turn, dispatchTool, new AbortController().signal)).toBe(dispatchTool);
  });

  test('codex approval question is answered through the ACP turn approver', async () => {
    const titles: string[] = [];
    const req = {
      backendId: 'codex-app-server', sessionId: 's',
      questions: [{ id: 'codex_approval', header: 'Approve?', question: 'codex exec: rm x', options: [] }],
    };
    expect(await answerCodexApprovalQuestion(req, async (r) => { titles.push(r.title); return false; }))
      .toEqual({ answers: { codex_approval: 'Reject' } });
    expect(await answerCodexApprovalQuestion(req, async () => true))
      .toEqual({ answers: { codex_approval: 'Allow once' } });
    expect(await answerCodexApprovalQuestion({ ...req, questions: [{ ...req.questions[0]!, id: 'other' }] }, async () => true))
      .toBeNull();
    expect(titles).toEqual(['codex exec: rm x']);
  });

  test('Codex ACP turn attaches this turn’s permission approver', async () => {
    const abort = new AbortController();
    const bridge = createInProcessAcpBridge();
    const received: string[] = [];
    const server = runAcpServer({
      shutdownSignal: abort.signal,
      transportFactory: async (onConnection): Promise<AcpTransportServer> => {
        void onConnection({
          readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'codex-approval',
          close: async () => { try { await bridge.a.writable.close(); } catch {} },
        });
        return { kind: 'in-process', address: 'test://codex-approval', close: async () => {} };
      },
      runCodexTurn: async (opts) => {
        expect(opts.permissionApprover).toBeDefined();
        // Counter-example 6: the adapter built with the turn approver asks the
        // ACP client instead of auto-approving.
        const adapter = createCodexApprovalAdapter({ permissionApprover: opts.permissionApprover! });
        const decision = await adapter.onExecPolicyAmendment({
          sessionId: String(opts.chatId), command: ['pwd'], cwd: '/tmp', kind: 'exec-policy',
        });
        expect(decision.approved).toBe(false);
        received.push('checked');
        return { text: '', stopReason: 'end_turn' };
      },
    });
    const client = acp.client({ name: 'test' })
      .onNotification(acp.methods.client.session.update, () => {})
      .onRequest(acp.methods.client.session.requestPermission, async ({ params: req }) => {
        received.push(req.toolCall.title ?? '');
        return { outcome: { outcome: 'cancelled' as const } };
      })
      .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    try {
      await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: '/tmp', mcpServers: [] });
      await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'try shell' }] });
      expect(received).toEqual(['codex exec', 'checked']);
    } finally {
      abort.abort();
      try { await bridge.b.writable.close(); } catch {}
      try { await bridge.a.writable.close(); } catch {}
      await server;
    }
  });

  test('ACP prompt owns the rejection set, not the session', async () => {
    const asked: string[] = [];
    const results: Array<{ allowed: boolean; reason?: string }> = [];
    let turn = 0;
    await withAcpClient({}, async (ctx) => {
      turn++;
      for (const tool of turn === 1 ? ['Bash', 'Bash', 'Write'] : ['Bash']) {
        results.push(await ctx.approveTool!(request(tool)));
      }
    }, async (req) => {
      asked.push(req.toolCall.title ?? '');
      return { outcome: { outcome: 'selected', optionId: req.options.find((o) => o.optionId.endsWith('reject-once'))!.optionId } };
    }, 2);
    expect(asked).toEqual(['Bash', 'Write', 'Bash']);
    expect(results).toEqual(Array.from({ length: 4 }, () => ({ allowed: false, reason: 'rejected' })));
  });

  test('configured ACP approval timeout applies to an unresponsive client; absent/invalid values keep 60000', async () => {
    expect(DEFAULT_APPROVAL_TIMEOUT_MS).toBe(60_000);
    const configs = [
      [{ acp: { toolApproval: { timeoutMs: 1500 } } }, 1500],
      [{}, 60_000],
      [{ acp: { toolApproval: { timeoutMs: 1.5 } } }, 60_000],
      [{ acp: { toolApproval: { timeoutMs: 0 } } }, 60_000],
    ] as const;
    for (const [config, expected] of configs) {
      const root = mkdtempSync(join(tmpdir(), 'acp-config-'));
      try {
        const path = join(root, 'config.json');
        writeFileSync(path, JSON.stringify(config));
        expect(getUserConfig(path).acp.toolApproval.timeoutMs).toBe(expected);
      } finally {
        resetUserConfig();
        rmSync(root, { recursive: true, force: true });
      }
    }
    let calls = 0;
    const started = Date.now();
    await withAcpClient({ acp: { toolApproval: { timeoutMs: 1500 } } }, async (ctx) => {
      expect(await ctx.approveTool!(request('Bash'))).toEqual({ allowed: false, reason: 'timeout' });
    }, async () => { calls++; return new Promise(() => {}); });
    expect(calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  test('live ACP turn gates tools and clears allow-always when the last peer disconnects', async () => {
    const abort = new AbortController();
    const bridges = [createInProcessAcpBridge(), createInProcessAcpBridge()];
    let nextPeer = 0;
    let permissionRequests = 0;
    const executed: string[] = [];
    const server = runAcpServer({
      hasSession: () => true,
      shutdownSignal: abort.signal,
      transportFactory: async (onConnection): Promise<AcpTransportServer> => {
        for (const bridge of bridges) {
          void onConnection({
            readable: bridge.a.readable, writable: bridge.a.writable,
            peerId: `approval-${nextPeer++}`,
            close: async () => { try { await bridge.a.writable.close(); } catch {} },
          });
        }
        return { kind: 'in-process', address: 'test://approval', close: async () => {} };
      },
      runTurn: async (turn) => {
        for (const name of ['PtyShellSend', 'PtyShellSend', 'Read', 'Bash']) {
          const gate = await turn.approveTool!(request(name));
          if (gate.allowed) executed.push(name);
        }
      },
    });
    const clients = bridges.map((bridge) => acp.client({ name: 'test' })
      .onNotification(acp.methods.client.session.update, () => {})
      .onRequest(acp.methods.client.session.requestPermission, async ({ params: req }) => {
        permissionRequests++;
        const kind = req.toolCall.title === 'PtyShellSend' ? 'allow-always' : 'reject-once';
        return { outcome: { outcome: 'selected' as const, optionId: req.options.find((opt) => opt.optionId.endsWith(kind))!.optionId } };
      })
      .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable)));
    try {
      for (const client of clients) await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      const { sessionId } = await clients[0]!.agent.request(acp.methods.agent.session.new, { cwd: '/tmp', mcpServers: [] });
      await clients[0]!.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'run' }] });
      expect(executed).toEqual(['PtyShellSend', 'PtyShellSend', 'Read']);
      expect(permissionRequests).toBe(2);
      await bridges[0]!.b.writable.close();
      // The server clears allow-always when it observes the disconnect; SDK 2.x reads the closed stream
      // in a later event-loop task, so let that task run before the next peer connects.
      await new Promise((resolve) => setTimeout(resolve, 10));
      await clients[1]!.agent.request(acp.methods.agent.session.load, { sessionId, cwd: '/tmp', mcpServers: [] });
      await clients[1]!.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'again' }] });
      expect(executed).toEqual(['PtyShellSend', 'PtyShellSend', 'Read', 'PtyShellSend', 'PtyShellSend', 'Read']);
      expect(permissionRequests).toBe(4);
    } finally {
      abort.abort();
      for (const bridge of bridges) {
        try { await bridge.b.writable.close(); } catch {}
        try { await bridge.a.writable.close(); } catch {}
      }
      await server;
    }
  });
});


// The desktop chat's own turns carry no input source (apps/pwa/src/lib/chat-runtime.ts): they are the person's.
test('form preview permission is a person\'s chat turn and never a scheduled or tool-made one',async()=>{
  for(const [kind,expected] of [['keyboard',true],['pwa',true],['scheduled',false],['llm-tool',false],[undefined,true]] as const){
    const turn={isAborted:()=>false,requestApproval:async()=>({decision:'approved'}),promptMeta:kind?{input_source:{kind}}:undefined} as unknown as AcpTurnContext;
    const dispatch=acpApprovalGatedDispatch(turn,async()=>browserChatApproval.getStore()?.interactive,new AbortController().signal);
    expect(await dispatch('desktop_browser_fill_form',{interactive:true})).toBe(expected);
  }
});
