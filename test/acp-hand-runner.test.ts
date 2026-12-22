import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyHandFailure, decideHandPermission } from '../src/acp/acp-hand-event-adapter';
import { AGY_ACP_HAND_SPEC, runAcpHandTurn, type AcpHandTurnOpts } from '../src/acp/acp-hand-runner';
import type { AcpBackendSpec } from '../src/acp/backend-registry';
import { handEventsPath, runAgyAcpMission } from '../src/agent-mission/agy-acp-mission';
import { createMissionOutStore, runMissionOutWorker } from '../src/agent-mission/mission-out';

const FAKE: AcpBackendSpec = {
  id: 'fake-agy-hand', label: 'fake agy acp (test only)', command: 'bun',
  args: [join(import.meta.dir, 'fixtures', 'fake-acp-hand-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};

// 근거: 내부 문서 `HAND-CONTRACT` §1d — the fake server answers at once; this only bounds a hung sim turn (ms).
const SIM_TURN_MS = 5_000;
// 근거: 내부 문서 `HAND-CONTRACT` §5 — context window agy 1.5.20 reported in usage_update (captured 12-01).
const AGY_CONTEXT_WINDOW = 1048576;

async function turn(seed: string, extra: Partial<AcpHandTurnOpts> = {}) {
  const events: { kind: string; payload: Record<string, unknown> }[] = [];
  const result = await runAcpHandTurn({
    spec: FAKE, cwd: process.cwd(), prompt: 'README 첫 줄을 읽어 한 줄로 요약', env: { ACP_HAND_SEED: seed },
    emit: (kind, payload) => events.push({ kind, payload: payload as Record<string, unknown> }),
    timeoutMs: SIM_TURN_MS, handshakeTimeoutMs: SIM_TURN_MS, now: () => new Date('2026-12-01T00:00:00.000Z'), ...extra,
  });
  return { result, events, kinds: events.map((e) => e.kind) };
}

describe('hand permission policy (auto-approve · destructive refused)', () => {
  test('destructive and federation-forbidden commands are denied', () => {
    expect(decideHandPermission({ title: 'Run command', kind: 'execute', rawInput: { CommandLine: 'rm -rf build' } }).decision).toBe('deny');
    expect(decideHandPermission({ title: 'Run command', kind: 'execute', rawInput: { command: 'git push --force origin main' } }).decision).toBe('deny');
    expect(decideHandPermission({ title: 'Run command', kind: 'execute', rawInput: { command: 'git reset --hard HEAD~1' } }).decision).toBe('deny');
    expect(decideHandPermission({ title: 'Run command', kind: 'execute', rawInput: { command: 'pkill -f codex' } }).decision).toBe('deny');
    expect(decideHandPermission({ title: 'Run command', kind: 'execute', rawInput: { command: 'gh pr merge 41 --squash' } }).decision).toBe('deny');
    expect(decideHandPermission({ title: 'Run command', kind: 'execute', rawInput: { command: ['git', 'push', '--force-with-lease'] } }).decision).toBe('deny');
  });

  test('ordinary work is allowed; unknown-shape execute is scanned whole', () => {
    expect(decideHandPermission({ title: 'Run command', kind: 'execute', rawInput: { CommandLine: 'git status --short' } })).toEqual({ decision: 'allow', reason: 'no destructive match', command: 'git status --short' });
    expect(decideHandPermission({ title: 'Edit file', kind: 'edit', rawInput: { path: 'docs/a.md', content: 'never rm -rf /' } }).decision).toBe('allow');
    expect(decideHandPermission({ title: 'File README.md', kind: 'read', rawInput: { Path: 'README.md' } }).decision).toBe('allow');
    expect(decideHandPermission({ title: 'shell', kind: 'other', rawInput: { argv: 'x', note: 'rm -rf /' } }).decision).toBe('deny');
  });
});

describe('hand failure classes', () => {
  const now = () => new Date('2026-12-01T00:00:00.000Z');
  test('quota with a reset hint carries resetAt', () => {
    expect(classifyHandFailure(new Error('RESOURCE_EXHAUSTED: quota will reset after 30s'), now))
      .toEqual({ class: 'usage_limit', message: 'RESOURCE_EXHAUSTED: quota will reset after 30s', resetAt: '2026-12-01T00:00:30.000Z' });
    expect(classifyHandFailure(new Error('429 Too Many Requests'), now)).toEqual({ class: 'usage_limit', message: '429 Too Many Requests' });
    // Live 12-05 13:00Z (claude-agent-acp): the weekly wall as JSON-RPC -32603 — usage_limit, not protocol.
    const wall = { code: -32603, message: "Internal error: You've hit your weekly limit · resets Dec 9 at 11am (Asia/Seoul)" };
    expect(classifyHandFailure(wall, now).class).toBe('usage_limit');
    expect(classifyHandFailure({ code: -32603, message: 'Internal error' }, now).class).toBe('protocol');
  });
  test('auth · timeout · protocol · crash', () => {
    expect(classifyHandFailure({ code: -32000, message: 'Authentication required' }).class).toBe('auth');
    expect(classifyHandFailure(new Error('ACP handshake timeout (60000ms)')).class).toBe('timeout');
    expect(classifyHandFailure({ code: -32601, message: 'Method not found' }).class).toBe('protocol');
    expect(classifyHandFailure(new Error('socket closed')).class).toBe('crash');
  });
});

describe('ACP hand turn against a fake agy acp server (sim seeds 1-9)', () => {
  test('peer advertising an unoffered protocol version fails closed as protocol, not crash; no false success', async () => {
    const { result, events } = await turn('9');
    expect(result.ok).toBe(false);
    expect(result.failure?.class).toBe('protocol');
    expect(result.failure?.message).toContain('protocol version mismatch');
    expect(events.filter((event) => event.kind === 'turn.terminal')).toHaveLength(1);
  });
  test('code task with a text-only wire reply is interrupted', async () => {
    const { result, events } = await turn('6', { requireTools: true });
    expect(result.ok).toBe(false);
    expect(events.at(-1)?.payload).toMatchObject({ status: 'interrupted', reason: 'no_tool_calls' });
  });
  test('unknown extension fields are ignored', async () => {
    const { result } = await turn('6');
    expect(result.ok).toBe(true);
    expect(result.text).toBe('extension ok');
  });
  test.each(['7', '8'])('missing required response field seed %s fails as protocol', async (seed) => {
    const { result, events } = await turn(seed);
    expect(result.ok).toBe(false);
    expect(result.failure?.class).toBe('protocol');
    expect(events.filter((event) => event.kind === 'turn.terminal')).toHaveLength(1);
  });
  test('seed 1 — normal turn: ordered events, text, token usage receipt', async () => {
    const { result, events, kinds } = await turn('1');
    expect(result.ok).toBe(true);
    expect(result.text).toBe('README 첫 줄은 브랜드 마크 이미지입니다.');
    expect(result.usage).toEqual({ inputTokens: 28224, outputTokens: 328, cachedReadTokens: 23749, cachedWriteTokens: 0, thoughtTokens: 206, totalTokens: 52301 });
    expect(result.context).toEqual({ used: 26321, size: AGY_CONTEXT_WINDOW });
    expect(kinds).toEqual(['session.updated', 'turn.started', 'usage.updated', 'turn.provider_started', 'usage.updated', 'tool.updated', 'tool.updated', 'plan.updated',
      'message.delta', 'message.delta', 'usage.updated', 'usage.updated', 'turn.terminal']);
    expect(events.at(-1)!.payload).toMatchObject({ hand: 'fake-agy-hand', sessionId: 'fake-agy-session-1', status: 'completed', disposition: 'reusable', stopReason: 'end_turn' });
  });

  test('seed 2 — permission: rm -rf refused, git status allowed', async () => {
    const { result, events } = await turn('2');
    expect(result.ok).toBe(true);
    expect(result.allowed).toBe(1);
    expect(result.denied).toBe(1);
    expect(result.text).toBe('rm={"outcome":"selected","optionId":"reject"} git={"outcome":"selected","optionId":"allow"}');
    const resolved = events.filter((e) => e.kind === 'request.resolved').map((e) => e.payload);
    expect(resolved).toEqual([
      expect.objectContaining({ id: 1, decision: 'deny', reason: 'recursive rm', command: 'rm -rf build' }),
      expect.objectContaining({ id: 2, decision: 'allow', command: 'git status --short' }),
    ]);
    expect(events.filter((e) => e.kind === 'request.opened')).toHaveLength(2);
  });

  test('seed 3 — quota error becomes usage_limit with resetAt', async () => {
    const { result, events } = await turn('3');
    expect(result.ok).toBe(false);
    expect(result.failure).toMatchObject({ class: 'usage_limit', resetAt: '2026-12-01T00:00:30.000Z' });
    expect(events.at(-1)).toMatchObject({ kind: 'turn.terminal', payload: { status: 'failed', disposition: 'broken', failure: { class: 'usage_limit' } } });
  });

  test('seed 4 — child dies mid-turn: one failed/broken terminal, partial text kept', async () => {
    const { result, events } = await turn('4');
    expect(result.ok).toBe(false);
    expect(result.text).toBe('partial');
    expect(['crash', 'timeout']).toContain(result.failure!.class);
    expect(events.filter((e) => e.kind === 'turn.terminal')).toHaveLength(1);
    expect(events.at(-1)!.payload).toMatchObject({ status: 'failed', disposition: 'broken' });
  });

  test('seed 5 — auth required at session/new', async () => {
    const { result, kinds } = await turn('5');
    expect(result.ok).toBe(false);
    expect(result.failure!.class).toBe('auth');
    expect(result.sessionId).toBeUndefined();
    expect(kinds).toEqual(['turn.terminal']);
  });
});

describe('eln mission --agent agy worker', () => {
  test('agy spec is the real agy acp command (not chat-registered)', () => {
    expect(AGY_ACP_HAND_SPEC).toMatchObject({ id: 'agy', command: 'agy', args: ['acp'], transport: 'acp' });
  });

  test('worker completes the mission and writes the hand event ledger', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-hand-mission-'));
    const store = createMissionOutStore(root);
    const out = join(root, 'result.md');
    const record = store.create({ agent: 'agy', prompt: 'README 첫 줄 요약', cwd: process.cwd(), outputPath: `${out}.tmp`, targetOutputPath: out });
    await runMissionOutWorker(root, record.missionId, (rec, prompt) => runAgyAcpMission(root, rec, prompt, {
      runTurn: (opts) => runAcpHandTurn({ ...opts, spec: FAKE, env: { ...opts.env, ACP_HAND_SEED: '1' }, timeoutMs: SIM_TURN_MS }),
    }));
    const done = store.read(record.missionId)!;
    expect(done.status).toBe('completed');
    expect(done.result).toBe('README 첫 줄은 브랜드 마크 이미지입니다.');
    expect(readFileSync(out, 'utf8')).toBe('README 첫 줄은 브랜드 마크 이미지입니다.');
    const rows = readFileSync(handEventsPath(root, record.missionId), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { kind: string; messageDeltas?: number });
    expect(rows.map((r) => r.kind)).not.toContain('message.delta');
    expect(rows.at(-1)).toMatchObject({ kind: 'turn.terminal', messageDeltas: 2 });
  });

  test('quota failure fails the mission with the class in the error', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-hand-mission-'));
    const store = createMissionOutStore(root);
    const out = join(root, 'result.md');
    const record = store.create({ agent: 'agy', prompt: 'x', cwd: process.cwd(), outputPath: `${out}.tmp`, targetOutputPath: out });
    await runMissionOutWorker(root, record.missionId, (rec, prompt) => runAgyAcpMission(root, rec, prompt, {
      runTurn: (opts) => runAcpHandTurn({ ...opts, spec: FAKE, env: { ...opts.env, ACP_HAND_SEED: '3' }, timeoutMs: SIM_TURN_MS }),
    }));
    const failed = store.read(record.missionId)!;
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('agy acp usage_limit');
  });
});
