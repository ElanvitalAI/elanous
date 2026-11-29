// SESSION-ROTATE-ON-COMPACT-FAIL (CEO 11-29 «맥락 & 기억 고도화» · CONTEXT-MEMORY-UPGRADE 처방 1) — sim.
// The 11-29 OP session: 3 days · 33,012 rows · rotation failed 54/54 with «compact summarise timed out», so the session
// never rotated. Scenes (test universe: temp session root + temp state root · no live store):
//   A  a 30,000-row seat session · the summary hangs past its deadline → the rotation still happens (deterministic
//      handoff) · decision ids · commitments · PRs · WORLD · recent human turns are in the handoff · the archive keeps
//      every row · the next request is < 30 % of the 400K request cap.
//   B  rotation storm guard: attempts inside the cooldown never summarize again · a restart (in-memory state lost) still
//      sees the cooldown (session meta).
//   C  mail that arrives while the summary runs is not lost (store rows appended meanwhile · steer bucket).
//   D  the same through runTurn (TUI source · fake Codex wire): the turn after rotation is sent small.
//   E  compactConversation aborts a summary call at its deadline (the old check ran only after the stream ended).
// Expected values are literals (independent of the product's constants).

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as llmModule from '../llm.js';
import * as actualUserIntent from '../user-intent/index.js';
import { busPost } from '../op-context-bus/bus.js';
import { compactConversation } from '../compact/summarize.js';
import { createSession, loadSession, rewriteSessionMessages, appendMessage, type SerializedMessage } from './index.js';
import { drainPendingInterjections, enqueuePendingUserInput } from './pending-input.js';
import {
  attemptSessionRotation,
  DEFAULT_ROTATION_POLICY,
  parseRotationPolicy,
  resetRotationStateForTest,
  rotationBusAt,
  setRotationTestSeam,
  type RotationPolicy,
  type RotationSummarizeFn,
} from './session-rotation.js';
import { toLLM } from './chat.js';

let root = '';
const savedEnv: Record<string, string | undefined> = {};
const intentSpy = spyOn(actualUserIntent, 'userIntentLogger').mockImplementation(() => ({ emit: () => null } as never));
const NOW = Date.parse('2026-11-29T05:30:00.000Z'); // 14:30 KST
const REQUEST_CAP_CHARS = 400_000;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'session-rotate-sim-'));
  for (const key of ['HOME', 'ELANOUS_SESSION_ROOT', 'TZ']) savedEnv[key] = process.env[key];
  process.env.HOME = root;
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  process.env.TZ = 'Asia/Seoul';
});

afterAll(() => {
  intentSpy.mockRestore();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

afterEach(() => { resetRotationStateForTest(); });

/** A summarizer that never answers (the provider hangs) — counts its calls. */
function hangingSummarizer(calls: { n: number }, during?: () => void): RotationSummarizeFn {
  return () => { calls.n++; during?.(); return new Promise<string>(() => { /* never */ }); };
}

const FAST: RotationPolicy = { ...DEFAULT_ROTATION_POLICY, summaryTimeoutMs: 50 };

/** 30,000 rows: every 100th a human line · seat mail · replies · tool rows. The last row is an unanswered seat mail. */
function seedThirtyThousand(): { id: string } {
  const session = createSession({ model: 'sim-model', source: 'tui', title: 'OP seat' });
  const rows: SerializedMessage[] = [];
  const t0 = NOW - 3 * 86_400_000;
  for (let i = 0; i < 29_999; i++) {
    const ts = new Date(t0 + i * 8_000).toISOString();
    if (i % 100 === 0) rows.push({ role: 'user', content: `사람 지시 ${i}: 착지 줄을 본다 ${'맥락 '.repeat(20)}`, ts });
    else if (i % 4 === 1) rows.push({ role: 'user', content: `[TC] 보고 ${i} ${'x'.repeat(300)}`, ts, from: { kind: 'seat', seat: 'TC', msgId: 500_000 + i } as never });
    else if (i % 4 === 2) rows.push({ role: 'tool', content: '⚙️ Bash', ts, toolName: 'Bash', toolArgs: '{"command":"eln pr status"}', toolResult: 'y'.repeat(500) });
    else rows.push({ role: 'assistant', content: `처리 ${i} ${'r'.repeat(400)}`, ts, replyFinal: true });
  }
  // Facts the handoff must carry (placed in the middle and near the end of the record).
  rows[15_001] = { role: 'assistant', content: '결정 반영: D-20261128-16 (주식 최소 시작 12-12)', ts: rows[15_001]!.ts, replyFinal: true };
  rows[29_003] = { role: 'assistant', content: '결정 D-20261129-07 그림자 모드 금지 · PR #40831 착지 대기 · 우편 #135458 처리', ts: rows[29_003]!.ts, replyFinal: true };
  rows[29_007] = { role: 'assistant', content: '옛 결정 D-20261120-01 은 대체됨', ts: rows[29_007]!.ts, replyFinal: true };
  rows[29_010] = { role: 'tool', content: '⚙️ ScheduleWakeup', ts: new Date(NOW - 60_000).toISOString(), toolName: 'ScheduleWakeup', toolArgs: '{"delaySeconds":1800,"reason":"15:00 레일 재확인 약속"}' };
  rows[29_900] = { role: 'user', content: '마지막 사람 지시: 세션 회전을 고쳐라', ts: rows[29_900]!.ts };
  rows[29_901] = { role: 'assistant', content: '알겠습니다 — 회전 수리 착수', ts: rows[29_901]!.ts, replyFinal: true };
  rows.push({ role: 'user', content: '[JUD] 판정 완료 #40800', ts: new Date(NOW - 1_000).toISOString(), from: { kind: 'seat', seat: 'JUD', msgId: 999_001 } as never });
  rewriteSessionMessages(session.id, rows);
  return { id: session.id };
}

function busWorld(): { stateRoot: string } {
  const stateRoot = mkdtempSync(join(root, 'state-'));
  busPost(stateRoot, { type: 'commitment', from: 'OP', body: '17:00 까지 TC 에 착지 줄 보고', owner: 'OP', doneWhen: 'TC 회신' }, { space: 'OP', now: NOW - 3_600_000 });
  return { stateRoot };
}

const WORLD = '## WORLD — computed from facts at 14:29 (not hand-written · re-read sources before acting)\n- 판 0.4.1 · 착지 3/h';

describe('A · 30,000 rows · summary times out → rotation still happens', () => {
  test('deterministic handoff carries the facts · archive keeps every row · next request small', async () => {
    const { id } = seedThirtyThousand();
    const before = JSON.stringify(loadSession(id)!.messages);
    const { stateRoot } = busWorld();
    const calls = { n: 0 };
    const started = Date.now();
    const result = await attemptSessionRotation({
      sessionId: id, turnInFlight: false, modelId: 'sim-model',
      summarizeFn: hangingSummarizer(calls), policy: FAST, bus: rotationBusAt(stateRoot, 'OP'),
      volatileBlocks: ['## Inbox (unhandled)\n- none', WORLD], now: () => NOW,
    });
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(result).toMatchObject({ rotated: true, mode: 'deterministic', summaryError: 'compact summarise timed out' });
    expect(calls.n).toBe(1);

    // archive = the whole old record, byte for byte
    const archive = loadSession(result.archiveId!)!;
    expect(archive.messages.length).toBe(30_000);
    expect(JSON.stringify(archive.messages)).toBe(before);
    expect(archive.meta.rotatedArchiveOf).toBe(id);

    // live = [handoff, the rows after the last answer: TC mail 29997 · its tool row · the JUD mail] — unanswered mail stays verbatim
    const live = loadSession(id)!;
    expect(live.messages.map((m) => m.role)).toEqual(['system', 'user', 'tool', 'user']);
    expect(live.messages[1]!.content.startsWith('[TC] 보고 29997 ')).toBe(true);
    expect(live.messages[3]!.content).toBe('[JUD] 판정 완료 #40800');
    expect(live.meta.rotation).toMatchObject({ archiveId: result.archiveId, mode: 'deterministic', count: 1, reason: 'compact summarise timed out' });

    const doc = live.messages[0]!.content;
    expect(doc).toContain('mode="deterministic"');
    expect(doc).toContain('(summary unavailable: compact summarise timed out — deterministic handoff)');
    expect(doc).toContain('archived as session ' + result.archiveId);
    // decisions: today and yesterday only
    expect(doc).toContain('- D-20261129-07 — 결정 D-20261129-07 그림자 모드 금지');
    expect(doc).toContain('- D-20261128-16 — 결정 반영: D-20261128-16');
    expect(doc).not.toContain('D-20261120-01');
    // commitments: the bus commitment and the wakeup still due
    expect(doc).toContain('17:00 까지 TC 에 착지 줄 보고 (owner OP · done when TC 회신)');
    expect(doc).toContain('15:00 레일 재확인 약속');
    // PRs: five-digit PR numbers, not six-digit mail ids
    expect(doc).toContain('- #40831 — ');
    expect(doc).not.toContain('- #13545');
    // WORLD and recent human turns verbatim
    expect(doc).toContain('## WORLD at rotation\n## WORLD — computed from facts at 14:29');
    expect(doc).toContain('마지막 사람 지시: 세션 회전을 고쳐라\n→ reply: 알겠습니다 — 회전 수리 착수');
    expect(doc).toContain('Recent human turns (verbatim · last 13)');
    expect(doc.length).toBeLessThanOrEqual(60_000);

    // the next request's history (the record the turn replays) is < 30 % of the 400K request cap
    const wireChars = JSON.stringify(toLLM(live.messages, 'system prompt')).length;
    expect(wireChars).toBeLessThan(REQUEST_CAP_CHARS * 0.3);

    // the bus got one handoff line in the seat's own space (not addressed → wakes nobody)
    const busLines = readFileSync(join(stateRoot, 'op-context-bus', 'OP.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const handoff = busLines.filter((l) => l.type === 'handoff');
    expect(handoff.length).toBe(1);
    expect(handoff[0].from).toBe('OP');
    expect(handoff[0].owner).toBeUndefined();
    expect(handoff[0].refs).toEqual([`session:${id}`, `archive:${result.archiveId}`]);
    expect(handoff[0].body).toContain('session rotated (deterministic · summary: compact summarise timed out) · 30000 rows → archive');
  }, 120_000);
});

describe('B · rotation storm guard', () => {
  test('inside the cooldown nothing summarizes again — also after a restart', async () => {
    const { id } = seedThirtyThousand();
    const calls = { n: 0 };
    let clock = NOW;
    const base = { sessionId: id, turnInFlight: false, modelId: 'sim-model', summarizeFn: hangingSummarizer(calls), policy: FAST, bus: null, now: () => clock };
    expect((await attemptSessionRotation(base)).rotated).toBe(true);
    // grow the live record past the trigger again at once — still the cooldown
    const big: SerializedMessage[] = Array.from({ length: 4_000 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'z'.repeat(1_000), ts: new Date(NOW + i).toISOString(), ...(i % 2 ? {} : { from: { kind: 'seat', seat: 'TC' } as never }) }));
    rewriteSessionMessages(id, [...loadSession(id)!.messages, ...big]);
    for (let k = 0; k < 5; k++) {
      clock = NOW + k * 60_000;
      expect(await attemptSessionRotation(base)).toEqual({ rotated: false, reason: 'cooldown' });
    }
    resetRotationStateForTest(); // a restart: the in-memory state is gone
    clock = NOW + 29 * 60_000;
    expect(await attemptSessionRotation(base)).toEqual({ rotated: false, reason: 'cooldown' });
    expect(calls.n).toBe(1);
    // past the cooldown the grown record rotates once more (count 2)
    clock = NOW + 31 * 60_000;
    const second = await attemptSessionRotation(base);
    expect(second.rotated).toBe(true);
    expect(loadSession(id)!.meta.rotation!.count).toBe(2);
    expect(calls.n).toBe(2);
  }, 120_000);

  test('the archive keeps the owner and project of the live session', async () => {
    const { id } = seedThirtyThousand();
    const { updateSessionMeta } = await import('./index.js');
    updateSessionMeta(id, (m) => { m.ownerMemberId = 'member-7'; m.projectId = 'proj-a'; });
    const result = await attemptSessionRotation({ sessionId: id, turnInFlight: false, summarizeFn: hangingSummarizer({ n: 0 }), policy: FAST, bus: null });
    expect(result.rotated).toBe(true);
    const meta = loadSession(result.archiveId!)!.meta;
    expect([meta.ownerMemberId, meta.projectId, meta.rotatedArchiveOf]).toEqual(['member-7', 'proj-a', id]);
  }, 60_000);

  test('below the trigger nothing rotates', async () => {
    const session = createSession({ model: 'sim-model' });
    appendMessage(session.id, { role: 'user', content: 'hi', ts: new Date(NOW).toISOString() });
    appendMessage(session.id, { role: 'assistant', content: 'hello', ts: new Date(NOW).toISOString() });
    const calls = { n: 0 };
    expect(await attemptSessionRotation({ sessionId: session.id, turnInFlight: false, summarizeFn: hangingSummarizer(calls), policy: FAST, bus: null }))
      .toEqual({ rotated: false, reason: 'below-threshold' });
    expect(calls.n).toBe(0);
  });

  test('an unanswered human turn never rotates', async () => {
    const { id } = seedThirtyThousand();
    appendMessage(id, { role: 'user', content: '지금 답해', ts: new Date(NOW).toISOString() });
    const calls = { n: 0 };
    expect(await attemptSessionRotation({ sessionId: id, turnInFlight: false, summarizeFn: hangingSummarizer(calls), policy: FAST, bus: null }))
      .toEqual({ rotated: false, reason: 'human-turn-open' });
    expect(calls.n).toBe(0);
  }, 60_000);
});

describe('C · mail during the rotation is not lost', () => {
  test('a row appended and a steer queued while the summary runs both survive', async () => {
    const { id } = seedThirtyThousand();
    const calls = { n: 0 };
    let steerId: string | null = null;
    const result = await attemptSessionRotation({
      sessionId: id, turnInFlight: false, policy: FAST, bus: null, now: () => NOW,
      summarizeFn: hangingSummarizer(calls, () => {
        appendMessage(id, { role: 'user', content: '[RES] 도착한 우편 #777', ts: new Date(NOW).toISOString(), from: { kind: 'seat', seat: 'RES', msgId: 777 } as never });
        steerId = enqueuePendingUserInput(id, '[REL] 턴 중 우편', undefined, { msgId: 778, from: 'REL' });
      }),
    });
    expect(result.rotated).toBe(true);
    const live = loadSession(id)!.messages;
    expect(live[0]!.content.startsWith('<session_handoff ')).toBe(true);
    expect(live.slice(1).map((m) => m.content.slice(0, 16))).toEqual(['[TC] 보고 29997 xx', '⚙️ Bash', '[JUD] 판정 완료 #408', '[RES] 도착한 우편 #77']);
    expect(steerId).not.toBeNull();
    const drained = drainPendingInterjections(id);
    expect(drained).toHaveLength(1);
    expect(drained[0]).toMatchObject({ kind: 'seat-mail', msgId: 778, text: '[REL] 턴 중 우편' });
  }, 60_000);
});

describe('D · through runTurn (TUI source)', () => {
  test('a machine turn on a 30,000-row session rotates and is sent small', async () => {
    const { id } = seedThirtyThousand();
    const calls = { n: 0 };
    setRotationTestSeam({ policy: FAST, summarizeFn: hangingSummarizer(calls), bus: null });
    const sent: number[] = [];
    const provider: llmModule.LLMProvider = {
      name: 'sim-provider', defaultModel: 'sim-model', available: () => true,
      async *chat() { yield 'unused'; },
      async *streamChat(messages) {
        sent.push(JSON.stringify(messages).length);
        yield { type: 'text', delta: 'ok' };
      },
    };
    const { runTurn } = await import('./chat.js');
    const status: string[] = [];
    await runTurn({
      userConfig: { llm: { provider: 'sim-provider', model: 'sim-model', memoryJudge: { enabled: false, crossRecall: false } } } as never,
      sessionId: id,
      userText: '[OPS] 30분 공보',
      from: { kind: 'seat', seat: 'OPS', msgId: 999_002 } as never,
      systemPrompt: 'seat system prompt',
      skipMemoryInjection: true,
      provider,
      onStatusLine: (line) => status.push(line),
    });
    const live = loadSession(id)!;
    expect(live.meta.rotation?.mode).toBe('deterministic');
    expect(live.messages[0]!.role).toBe('system');
    expect(live.messages[0]!.content).toContain('<session_handoff');
    expect(live.messages.filter((m) => m.content === '[OPS] 30분 공보').length).toBe(1);
    expect(status.some((l) => l.startsWith('↻ session rotated (deterministic)'))).toBe(true);
    expect(sent.length).toBeGreaterThan(0);
    expect(Math.max(...sent)).toBeLessThan(REQUEST_CAP_CHARS * 0.3);
  }, 120_000);
});

describe('E · compactConversation aborts at its deadline', () => {
  test('a hanging provider call is aborted and reported as timed out', async () => {
    let signal: AbortSignal | undefined;
    const spy = spyOn(llmModule, 'streamLLM').mockImplementation(((_m: unknown, _c: unknown, opts: { signal?: AbortSignal }) => {
      signal = opts.signal;
      return new Promise<string>(() => { /* never */ });
    }) as never);
    try {
      const started = Date.now();
      await expect(compactConversation([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }], { timeoutMs: 40 }))
        .rejects.toThrow('compact summarise timed out');
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(signal?.aborted).toBe(true);
    } finally { spy.mockRestore(); }
  });

  test('a summary that arrives in time is kept', async () => {
    const spy = spyOn(llmModule, 'streamLLM').mockImplementation((async () => '<analysis>x</analysis>## Goal\n- g') as never);
    try {
      const r = await compactConversation([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }], { timeoutMs: 5_000 });
      expect(r.summary).toBe('## Goal\n- g');
    } finally { spy.mockRestore(); }
  });
});

describe('policy file', () => {
  test('graphs/policies/session-rotation.yaml reads as written', () => {
    const p = parseRotationPolicy(readFileSync(resolve(import.meta.dir, '../../graphs/policies/session-rotation.yaml'), 'utf8'));
    expect(p).toEqual({
      recordTokens: 240000, noOpStreak: 2, humanTurnCap: 400, cooldownMs: 1_800_000, summaryTimeoutMs: 120000,
      handoffMaxChars: 60000, recentHumanTurns: 13, humanTurnChars: 4000, replyChars: 800, worldChars: 8000,
      prMax: 20, decisionMax: 30, commitmentWindowMs: 259_200_000, commitmentMax: 15,
    });
    expect(parseRotationPolicy('version: 1\n')).toEqual(DEFAULT_ROTATION_POLICY);
  });
});
