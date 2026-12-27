// ACP-ABORT-HONOR — an ACP turn (agy · claude-agent-acp) whose AbortSignal fires sends session/cancel, rejects inside its
// budget with a «timeout» error when the abort was the budget, and stops the child when the peer ignores the cancel.
// The peer is the fake ACP server (test/fixtures/fake-acp-llm-server.ts): `MARK:sleep<ms>` ignores session/cancel and
// answers only after <ms>; every session/cancel it reads leaves `cancel-seen` in FAKE_ACP_LLM_STATE; a system prompt with
// `MARK:hang-open` stalls session/new and a prompt on that session leaves `slow-open-prompted`.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpAgent } from '../../acp/client';
import type { AcpBackendSpec } from '../../acp/backend-registry';
import type { LLMMessage, LLMStreamEvent } from '../../llm';
import { agentVoiceLlm } from '../../loop-agent/role-llm';
import { ACP_LLM_BACKENDS, type AcpLlmBackendId } from './backends';
import { AcpLlmError } from './errors';
import { AcpLlmPool, defaultPoolPolicy } from './pool';
import { makeAcpLlmProvider } from './provider';

const FAKE: AcpBackendSpec = {
  id: 'fake-acp-llm', label: 'fake ACP LLM server (test only)', command: 'bun',
  args: [join(import.meta.dir, '..', '..', '..', 'test', 'fixtures', 'fake-acp-llm-server.ts')], npmPackage: '', npmVersion: '', transport: 'acp',
};
const GB = 1024 ** 3;
// Source: #45396. The 1.5 s test budget lets the warm peer enter the prompt before aborting its 10-minute sleep.
const BUDGET_MS = 1_500;
const GRACE_MS = 300;
const HUNG = 'MARK:sleep600000';
const OPEN_BUDGET_MS = 400;

const pools: AcpLlmPool[] = [];
const spawned: number[] = [];
afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.dispose()));
  for (const pid of spawned.splice(0)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
});

function setup(backend: AcpLlmBackendId, onPromptDone?: () => void) {
  const state = mkdtempSync(join(tmpdir(), 'acp-abort-honor-'));
  const base = ACP_LLM_BACKENDS[backend];
  const profile = { ...base, spec: async () => FAKE, mcp: { ...base.mcp, transports: [] } };
  const pool = new AcpLlmPool(profile, {
    createAgent: (opts) => {
      const agent = new AcpAgent(opts);
      const prompt = agent.prompt.bind(agent);
      agent.prompt = async (...args) => {
        const result = await prompt(...args);
        // Observe completion after the provider has enqueued the real peer's result.
        if (onPromptDone) setImmediate(onPromptDone);
        return result;
      };
      return agent;
    },
    policy: { ...defaultPoolPolicy(16 * GB), startProbeMs: 3_000, sessionOpenMs: 3_000, stopGraceMs: GRACE_MS },
    env: { FAKE_ACP_LLM_STATE: state }, readRssMb: async () => 100,
  });
  pools.push(pool);
  const provider = makeAcpLlmProvider(backend, { pool, installed: () => true });
  return { pool, provider, state };
}

const user = (content: string): LLMMessage => ({ role: 'user', content });
async function textOf(gen: AsyncGenerator<LLMStreamEvent>): Promise<string> {
  let out = '';
  for await (const e of gen) if (e.type === 'text') out += (e as { delta: string }).delta;
  return out;
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
/** The worker pid of a warm pool — one echo call reports the fake server's own pid. */
async function warmPid(provider: ReturnType<typeof setup>['provider']): Promise<number> {
  const pid = (JSON.parse(await textOf(provider.streamChat!([user('MARK:echo')], {}))) as { pid: number }).pid;
  spawned.push(pid);
  return pid;
}
/** Wait at most `ms` for the fake peer to write its mark (it reads session/cancel on its own stdin loop). */
async function seenWithin(path: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (existsSync(path)) return true; await new Promise((r) => setTimeout(r, 25)); }
  return existsSync(path);
}
/** Wait at most `ms` for the pid to be gone (the pool's stop path, not this test, must end it). */
async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (!alive(pid)) return true; await new Promise((r) => setTimeout(r, 25)); }
  return !alive(pid);
}

test('ACP brain context window travels through the real provider stream', async () => {
  const { provider } = setup('agy');
  const events: LLMStreamEvent[] = [];
  for await (const event of provider.streamChat!([user('MARK:echo')], {})) events.push(event);
  expect(events.filter(event => event.type === 'context_window')).toEqual([{ type: 'context_window', used: 0, size: 1048576 }]); // 출처: 내부 문서 `SIMKIT` §4 — fake ACP peer's reported window
});

test('aborting startup wakes the next caller queued for the only worker slot', async () => {
  // Source: #45396 Terra startup regression. Count spec reads from zero and stall only the first.
  let attempts = 0;
  const pool = new AcpLlmPool({
    ...ACP_LLM_BACKENDS.agy,
    spec: async () => ++attempts === 1 ? new Promise<AcpBackendSpec>(() => {}) : FAKE,
  }, { policy: { ...defaultPoolPolicy(16 * GB), maxWorkers: 1 } }); // Source: #45396 requires a single slot to force queuing.
  pools.push(pool);
  const provider = makeAcpLlmProvider('agy', { pool, installed: () => true });
  const ctl = new AbortController();
  const first = textOf(provider.streamChat!([user('MARK:echo')], { signal: ctl.signal }));
  const next = textOf(provider.streamChat!([user('MARK:echo')], { signal: AbortSignal.timeout(BUDGET_MS) }));
  expect(pool.stats().waiting).toBe(1);
  ctl.abort();
  await expect(first).rejects.toMatchObject({ kind: 'aborted' });
  const reply = JSON.parse(await next);
  // Source: #45396. A real child reports a positive process ID in its echo.
  expect(reply.pid).toBeGreaterThan(0);
  expect(pool.stats().waiting).toBe(0);
  expect(attempts).toBe(2);
});

describe.each(['agy', 'claude'] as const)('ACP abort honor — %s', (backend) => {
  test('C1/E1/E3 budget abort on a peer that ignores cancel → cancel sent · timeout error inside the budget · child gone', async () => {
    const { pool, provider, state } = setup(backend);
    const pid = await warmPid(provider);
    const started = Date.now();
    let error: unknown = null;
    try { await textOf(provider.streamChat!([user(HUNG)], { signal: AbortSignal.timeout(BUDGET_MS) })); } catch (e) { error = e; }
    const elapsed = Date.now() - started;
    expect(error instanceof AcpLlmError).toBe(true);
    expect((error as AcpLlmError).kind).toBe('timeout');
    expect((error as AcpLlmError).message).toContain('did not finish the answer within');
    // Source: #45396. Allow one second of scheduling slack beyond the 1.5 s abort deadline.
    expect(elapsed).toBeLessThan(2_500);
    expect(await seenWithin(join(state, 'cancel-seen'), GRACE_MS)).toBe(true);
    expect(await goneWithin(pid, 3 * GRACE_MS + 1_000)).toBe(true);
    expect(pool.stats().workers).toBe(0);
  }, 15_000);

  test('a caller abort (not a budget) stays «aborted» and still stops the child that ignores cancel', async () => {
    const { pool, provider } = setup(backend);
    const pid = await warmPid(provider);
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 200);
    let error: unknown = null;
    try { await textOf(provider.streamChat!([user(HUNG)], { signal: ctl.signal })); } catch (e) { error = e; }
    expect(error instanceof AcpLlmError && error.kind === 'aborted').toBe(true);
    expect(await goneWithin(pid, 3 * GRACE_MS + 1_000)).toBe(true);
    expect(pool.stats().workers).toBe(0);
  }, 15_000);

  test('a budget that runs out while the session opens → timeout error · the prompt is never sent · the worker is freed', async () => {
    const { pool, provider, state } = setup(backend);
    const pid = await warmPid(provider);
    const started = Date.now();
    let error: unknown = null;
    const messages: LLMMessage[] = [{ role: 'system', content: 'MARK:hang-open' }, user(HUNG)];
    try { await textOf(provider.streamChat!(messages, { signal: AbortSignal.timeout(OPEN_BUDGET_MS) })); } catch (e) { error = e; }
    const elapsed = Date.now() - started;
    expect(error instanceof AcpLlmError).toBe(true);
    expect((error as AcpLlmError).kind).toBe('timeout');
    expect(existsSync(join(state, 'open-started'))).toBe(true);
    // Source: #45396. A 400 ms budget plus scheduling slack, well before the 3 s handshake deadline.
    expect(elapsed).toBeLessThan(1_400);
    expect(existsSync(join(state, 'slow-open-prompted'))).toBe(false);
    expect(await goneWithin(pid, 3 * GRACE_MS + 1_000)).toBe(true);
    expect(pool.stats().workers).toBe(0);
    expect(pool.stats().busy).toBe(0);
  }, 15_000);

  test('a timeout while paused at text takes priority over a buffered completion', async () => {
    let done!: () => void;
    const buffered = new Promise<void>((resolve) => { done = resolve; });
    const { provider } = setup(backend, done);
    const ctl = new AbortController();
    const stream = provider.streamChat!([user('MARK:echo')], { signal: ctl.signal });
    let first = await stream.next();
    while (!first.done && first.value.type !== 'text') first = await stream.next();
    expect(first.value).toMatchObject({ type: 'text' });
    await buffered;
    ctl.abort(new DOMException('Budget expired', 'TimeoutError'));
    await expect(stream.next()).rejects.toMatchObject({ kind: 'timeout' });
  });

  test('a cooperative peer is reused after caller cancellation without leaking late text', async () => {
    const { provider, state, pool } = setup(backend);
    const pid = await warmPid(provider);
    const ctl = new AbortController();
    const stream = provider.streamChat!([user('MARK:late-cancel')], { signal: ctl.signal });
    let first = await stream.next();
    while (!first.done && first.value.type !== 'text') first = await stream.next();
    expect(first.value).toMatchObject({ type: 'text', delta: 'partial ' });
    ctl.abort();
    await expect(stream.next()).rejects.toMatchObject({ kind: 'aborted' });
    expect(await seenWithin(join(state, 'cancel-received'), GRACE_MS)).toBe(true);
    const until = Date.now() + GRACE_MS;
    while (pool.stats().busy && Date.now() < until) await Bun.sleep(10);
    expect(pool.stats().busy).toBe(0);
    expect(await warmPid(provider)).toBe(pid);
    expect(existsSync(join(state, 'late-sent'))).toBe(true);
  });

  test('E2 an answer inside the budget → no cancel · normal text · the warm child stays', async () => {
    const { pool, provider, state } = setup(backend);
    const pid = await warmPid(provider);
    const text = await textOf(provider.streamChat!([user('MARK:echo')], { signal: AbortSignal.timeout(10_000) }));
    expect((JSON.parse(text) as { pid: number }).pid).toBe(pid);
    expect(existsSync(join(state, 'cancel-seen'))).toBe(false);
    expect(alive(pid)).toBe(true);
    expect(pool.stats().workers).toBe(1);
  }, 15_000);
});

describe('U1 agentVoiceLlm turn with timeoutMs on the real acp-llm provider entry', () => {
  test('hung agy peer → the voice turn fails inside its budget and no ACP child is left', async () => {
    const { pool, provider } = setup('agy');
    const pid = await warmPid(provider);
    // The voice ladder's stream step drives the injected provider with the signal agentVoiceLlm builds from timeoutMs.
    const deps = {
      resolve: () => ({ provider: 'acp:agy', model: 'agy:' }), provider: () => provider,
      stream: (messages: Array<{ role: 'system' | 'user'; content: string }>, opts: Record<string, unknown>) =>
        textOf(provider.streamChat!(messages, opts.signal instanceof AbortSignal ? { signal: opts.signal } : {})),
    };
    const { llm } = agentVoiceLlm({ id: 'abort-honor-probe', voice: { role: 'abort-honor-probe' } }, { site: 'test:acp-abort-honor', timeoutMs: BUDGET_MS }, deps, undefined, {});
    expect(llm).not.toBeNull();
    const started = Date.now();
    let error: unknown = null;
    try { await llm!.complete('Be terse.', HUNG); } catch (e) { error = e; }
    expect(String((error as Error)?.message)).toContain('within');
    // Source: #45396. Allow one second of scheduling slack beyond the 1.5 s voice deadline.
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(await goneWithin(pid, 3 * GRACE_MS + 1_000)).toBe(true);
    expect(pool.stats().workers).toBe(0);
  }, 15_000);
});
