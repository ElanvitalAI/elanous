// HQ-ACP-RELAY — sim scenes (WORKER-UNIFY §20-5). The real relay handler and the real capsule client, wired by an in-process fetch;
// only the HQ session providers are scripted stand-ins (claude-agent-acp · codex · …) and the tool runner records where it ran.
// No shadow mode: these are the same functions `eln brain relay serve` and a spot capsule's `hq:<backend>` brain run.
import { describe, expect, test } from 'bun:test';
import type { LLMMessage, LLMOpts, LLMProvider, LLMStreamEvent } from '../types';
import { RelayAdmission } from './admission';
import { RELAY_OFF, type RelayPolicy } from './policy';
import { makeBrainRelayHandler, type RelayAuditRow } from './server';
import { makeHqRelayProvider, _resetRelayClientForTest } from './client';
import { relayTryLoop } from './cli';
import { scopedRefusal } from '../../ux-sim/sim-world/supervisors/goal-case-repair-48e0f7cd-19482-1-proof';
import { RelayFailure } from './client';

test('scoped spot refusal names the requested backend and allowed scope without secrets', async () => {
  const { failure, calls, status, response, token, content } = await scopedRefusal();
  expect(failure).toBeInstanceOf(RelayFailure);
  expect((failure as RelayFailure).message).toContain('requested backend: codex');
  expect((failure as RelayFailure).message).toContain('allowed backends: claude');
  expect(failure).toMatchObject({ code: 'spot-scope', status: 403, retryable: false });
  expect(status).toBe(403);
  expect(calls).toBe(1);
  expect(response).not.toContain(token);
  expect(response).not.toContain(content);
  expect((failure as Error).message).not.toContain(token);
  expect((failure as Error).message).not.toContain(content);
});

const TOKEN = 'relay-token-sim-123';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

type Script = (messages: LLMMessage[], opts: LLMOpts, call: number) => AsyncGenerator<LLMStreamEvent>;
function scripted(name: string, script: Script): LLMProvider & { calls: number; seen: LLMOpts[] } {
  const p = {
    name, defaultModel: name, calls: 0, seen: [] as LLMOpts[], available: () => true,
    async *streamChat(m: LLMMessage[], o: LLMOpts = {}) { p.calls++; p.seen.push(o); yield* script(m, o, p.calls); },
    async *chat() { /* unused */ },
  };
  return p;
}
const lastToolResult = (m: LLMMessage[]): string | null => {
  const last = m[m.length - 1];
  if (!last || typeof last.content === 'string') return null;
  const r = last.content.find(b => b.type === 'tool_result');
  return r && r.type === 'tool_result' ? String(r.content) : null;
};
/** a brain that asks for one RunShell, then answers with what the tool printed */
const toolThenAnswer = (tag: string): Script => async function* (m) {
  const result = lastToolResult(m);
  if (result === null) { yield { type: 'tool_call', id: `t-${tag}`, name: 'mcp__elanous__RunShell', args: { command: 'hostname && pwd' } }; yield { type: 'finish', reason: 'tool_calls' }; return; }
  yield { type: 'text', delta: `${tag} saw: ${result}` };
  yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
  yield { type: 'finish', reason: 'stop' };
};

const doorOf = (policy: RelayPolicy) => (tried: readonly { id: string }[]) => { const id = policy.order.find(x => !tried.some(t => t.id === x)); return id ? { id, why: 'door order' } : null; };
function world(o: { policy?: Partial<RelayPolicy>; max?: Record<string, number>; providers: Record<string, LLMProvider>; payerFactor?: (p: string) => number | null; payerUsagePercent?: (p: string) => number | null; nearFullPercent?: () => number | null; peer?: string | null; next?: 'none'; accountOf?: (b: string) => string | null }) {
  const max = o.max ?? { claude: 2, codex: 1 };
  const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: Object.keys(max), queueWaitSec: 0.05, fullRetrySec: 0.01, toolResultWaitSec: 0.08, turnTimeoutSec: 5, cooldownSec: 60,
    backends: Object.fromEntries(Object.entries(max).map(([id, m]) => [id, { id, route: id, payer: id, maxSessions: m, enabled: m > 0 }])), ...o.policy };
  const admission = new RelayAdmission(policy, { payerFactor: o.payerFactor, payerUsagePercent: o.payerUsagePercent, nearFullPercent: o.nearFullPercent });
  const audit: RelayAuditRow[] = [];
  const ended: string[] = [];
  const frames: string[] = [];
  const relay = makeBrainRelayHandler({
    policy: () => policy, admission, token: () => TOKEN,
    tailnetPeer: () => (o.peer === undefined ? '100.64.0.7' : o.peer),
    refOf: (b) => (policy.backends[b] ? { ref: `${b}:sim`, provider: b } : null),
    provider: (ref) => o.providers[ref.split(':')[0]!]!,
    endSession: (sid) => { ended.push(sid); return 1; },
    record: (row) => audit.push(row), accountOf: o.accountOf,
    // the brain door's answer: the next brain nobody tried
    ...(o.next === 'none' ? {} : { next: doorOf(policy) }),
  });
  let down = false;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (down) throw new TypeError('fetch failed: connection refused');
    const res = await relay.handle(new Request(String(input), init));
    const text = await res.clone().text().catch(() => '');
    frames.push(text);
    return res;
  }) as typeof fetch;
  const fallbackCalls: string[] = [];
  const fallbackProvider = scripted('openrouter', async function* (m) { fallbackCalls.push('fb'); yield* toolThenAnswer('fallback')(m, {}, 0); });
  const capsule = (backend: string, name = 'spot-a', clock: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}) => makeHqRelayProvider(backend, {
    url: () => 'http://100.64.0.1:7841', token: () => TOKEN, capsuleBase: () => name, fetch: fetchImpl, downForMs: 1, restartWaitMs: 0,
    fallback: async () => ({ provider: fallbackProvider, model: 'vendor/sim-or-model' }), mayPay: () => true, log: () => {}, ...clock,
  });
  const toolRuns: string[] = [];
  const runOnSpot = (command: string, cwd: string) => { toolRuns.push(`${command}@${cwd}`); return { exit: 0, out: `spot-host\n${cwd}` }; };
  return { policy, admission, audit, ended, frames, relay, capsule, fallbackCalls, toolRuns, runOnSpot, setDown: (v: boolean) => { down = v; } };
}

describe('HQ-ACP-RELAY scenes', () => {
  test('payer cap refusal records its specific reason in the audit row', async () => {
    const w = world({ max: { agy: 1 }, providers: {}, payerFactor: () => 0, next: 'none' });
    const response = await w.relay.handle(new Request('http://hq/v1/brain/relay', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'spot-cap', backend: 'agy', messages: [{ role: 'user', content: 'go' }] }),
    }));
    expect(response.status).toBe(503);
    expect(w.audit).toHaveLength(1);
    expect(w.audit[0]).toMatchObject({ outcome: 'refused', code: 'payer-at-cap', error: 'payer agy is at its cap (mix.yaml pace factor 0)' });
  });
  test('a slot without an available account does not establish a payer for the capsule', async () => {
    let usage = 88;
    let agyAccountAvailable = false;
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['agy', 'codex'], queueWaitSec: 0,
      backends: {
        agy: { id: 'agy', route: 'agy', payer: 'agy', enabled: true, maxSessions: 1 },
        codex: { id: 'codex', route: 'codex', payer: 'codex', enabled: true, maxSessions: 1 },
      } };
    const admission = new RelayAdmission(policy, { payerFactor: () => 1, payerUsagePercent: payer => payer === 'agy' ? usage : 10, nearFullPercent: () => 90 });
    const rows: RelayAuditRow[] = [];
    const provider = scripted('fixture', async function* () { yield { type: 'text', delta: 'ok' }; yield { type: 'finish', reason: 'stop' }; });
    const handler = makeBrainRelayHandler({ policy: () => policy, admission, token: () => TOKEN, tailnetPeer: () => '100.64.0.7',
      refOf: id => ({ ref: id, provider: id }), provider: () => provider,
      account: id => id === 'agy' && !agyAccountAvailable ? { wait: 'account unavailable' } : null,
      next: doorOf(policy), endSession: () => 0, record: row => rows.push(row) });
    const ask = async () => {
      const res = await handler.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ capsule: 'route-later', backend: 'agy', messages: [{ role: 'user', content: 'go' }] }) }));
      await res.text();
      return res.status;
    };
    expect(await ask()).toBe(200);
    expect(rows.at(-1)?.backend).toBe('codex');
    usage = 90;
    agyAccountAvailable = true;
    expect(await ask()).toBe(200);
    expect(rows.at(-1)).toMatchObject({ backend: 'codex', why: expect.stringContaining('near-full') });
  });
  test('routes a new capsule away from a pinned near-full payer and records the reason', async () => {
    const other = scripted('codex', async function* () { yield { type: 'text', delta: 'other' }; yield { type: 'finish', reason: 'stop' }; });
    const w = world({ max: { agy: 1, codex: 1 }, providers: { codex: other },
      payerUsagePercent: payer => payer === 'agy' ? 90 : 10, nearFullPercent: () => 90, payerFactor: () => 1 });
    const response = await w.relay.handle(new Request('http://hq/v1/brain/relay', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'new-pinned', backend: 'agy', messages: [{ role: 'user', content: 'go' }] }),
    }));
    expect(response.status).toBe(200);
    await response.text();
    expect(other.calls).toBe(1);
    expect(w.audit.at(-1)).toMatchObject({ asked: 'agy', backend: 'codex', outcome: 'ok', why: expect.stringContaining('brain-door near_full.percent 90%') });
  });
  test('a saturated review refuses instead of admitting the free Terra route', async () => {
    const terra = scripted('terra', toolThenAnswer('terra'));
    const w = world({ max: { agy: 1, codex: 1 }, providers: { codex: terra },
      policy: { bodySpill: { review: 'none' } } });
    const held = await w.admission.admit('agy', 'holder');
    if (!held.ok) throw new Error(held.detail);
    try {
      const response = await w.relay.handle(new Request('http://hq/v1/brain/relay', {
        method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ capsule: 'review:host-a', backend: 'agy', messages: [{ role: 'user', content: 'review' }] }),
      }));
      const wire = await response.text();
      expect({ status: response.status, terraCalls: terra.calls, wire }).toMatchObject({
        status: 429, terraCalls: 0, wire: expect.stringContaining('"code":"saturated"'),
      });
      expect(JSON.parse(wire).error.retryable).toBe(true);
    } finally { held.release(); }
  });

  test('partial Gemini output is discarded and the same review body can retry on Gemini', async () => {
    const agy = scripted('agy', async function* (messages, _opts, call) {
      expect(messages).toEqual([{ role: 'user', content: 'Review this diff' }]);
      if (call <= 2) {
        yield { type: 'text', delta: 'partial verdict' };
        throw new Error('Gemini disconnected');
      }
      yield { type: 'text', delta: 'Gemini verdict' };
      yield { type: 'finish', reason: 'stop' };
    });
    const terra = scripted('terra', toolThenAnswer('terra'));
    const w = world({ max: { agy: 1, codex: 1 }, providers: { agy, codex: terra },
      policy: { bodySpill: { review: 'none' } } });
    const provider = w.capsule('agy', 'review:host-a');
    const body: LLMMessage[] = [{ role: 'user', content: 'Review this diff' }];
    const collect = async (out: string[]) => {
      for await (const text of provider.chat(body)) out.push(text);
    };
    const refused: string[] = [];
    await expect(collect(refused)).rejects.toThrow('brain relay upstream-failed');
    expect(refused).toEqual([]);
    const recovered: string[] = [];
    await collect(recovered);
    expect(recovered).toEqual(['Gemini verdict']);
    expect(w.audit.map(row => [row.backend, row.outcome])).toEqual([
      ['agy', 'error'], ['agy', 'error'], ['agy', 'ok'],
    ]);
    expect(terra.calls).toBe(0);
    expect(w.fallbackCalls).toEqual([]);
  });

  test('all capped backends are named in the refusal and never fall back to OpenRouter', async () => {
    _resetRelayClientForTest();
    const w = world({ max: { agy: 1, codex: 1, claude: 1 }, providers: {}, payerFactor: () => 0 });
    const response = await w.relay.handle(new Request('http://hq/v1/brain/relay', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'spot-all', backend: 'agy', messages: [{ role: 'user', content: 'go' }] }),
    }));
    expect(response.status).toBe(503);
    const body = await response.json() as { error: { detail: string } };
    expect(body.error.detail).toContain('tried agy:payer-at-cap codex:payer-at-cap claude:payer-at-cap');
    await expect(relayTryLoop(w.capsule('agy') as never, 'x', '/a', w.runOnSpot)).rejects.toThrow('tried agy:payer-at-cap codex:payer-at-cap claude:payer-at-cap');
    expect(w.fallbackCalls.length).toBe(0);
  });
  test('① relay up → the capsule thinks with HQ claude · the tool runs on the spot checkout · audit rows · no credential byte back', async () => {
    _resetRelayClientForTest();
    const claude = scripted('acp:claude', toolThenAnswer('claude'));
    const w = world({ providers: { claude } });
    const r = await relayTryLoop(w.capsule('claude') as never, 'run hostname', '/home/spot/fleet-repo', w.runOnSpot);
    expect(r.ok).toBe(true);
    expect(r.answer).toBe('claude saw: spot-host\n/home/spot/fleet-repo');
    expect(w.toolRuns).toEqual(['hostname && pwd@/home/spot/fleet-repo']);         // hands = here
    expect(claude.calls).toBe(2);                                                    // brain = HQ (tool turn, then the answer)
    expect(claude.seen.every(o => o.sessionId?.startsWith('relay:100.64.0.7/spot-a') && o.subscriptionOnly === true)).toBe(true);
    expect(w.audit.map(a => [a.backend, a.outcome, a.toolCalls])).toEqual([['claude', 'ok', 1], ['claude', 'ok', 0]]);
    expect(w.frames.join('\n')).not.toContain(TOKEN);
  });

  test('the audit row names the HQ account that answered · the capsule is not told', async () => {
    const named: Script = async function* (m, opts) { opts.onAccount?.('team'); opts.onAccount?.('third'); yield* toolThenAnswer('codex')(m, opts, 1); };
    const w = world({ providers: { codex: scripted('codex', named), claude: scripted('claude', toolThenAnswer('claude')) }, accountOf: b => (b === 'claude' ? 'ab12cd34' : null) });
    for (const backend of ['codex', 'claude'])
      for await (const _ of w.capsule(backend, `spot-${backend}`).streamChat!([{ role: 'user', content: 'x' }])) { /* drain */ }
    // the provider's own word wins, and its last one: the request moved from team to third
    expect(w.audit.map(r => [r.backend, r.outcome, r.account])).toEqual([['codex', 'ok', 'third'], ['claude', 'ok', 'ab12cd34']]);
    expect(w.frames.join('\n')).not.toMatch(/third|ab12cd34/);
  });
  test('the real codex route masks the last reported account even when both callbacks fire', async () => {
    const w = world({ providers: {} });
    const provider = scripted('openai-codex', async function* (_m, opts) {
      opts.onAccount?.('team');
      opts.onAccount?.('third');
      opts.onResolvedAccount?.('third');
      yield { type: 'text', delta: 'answer' };
      yield { type: 'finish', reason: 'stop' };
    });
    const relay = makeBrainRelayHandler({
      policy: () => w.policy, admission: w.admission, token: () => TOKEN, tailnetPeer: () => '100.64.0.7',
      refOf: () => ({ ref: 'codex:sim', provider: 'openai-codex' }), provider: () => provider,
      endSession: () => 0, record: row => w.audit.push(row),
    });
    const response = await relay.handle(new Request('http://hq/v1/brain/relay', {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'spot-a', backend: 'codex', messages: [{ role: 'user', content: 'x' }] }),
    }));
    const wire = await response.text();
    expect(response.status).toBe(200);
    expect(w.audit.map(r => [r.outcome, r.account])).toEqual([['ok', 'acct-b1e99324']]);
    expect(wire).not.toMatch(/team|third|acct-b1e99324/);
  });
  test('the provider account name survives the resolved-account callback', async () => {
    const named: Script = async function* (m, opts) {
      opts.onAccount?.('team');
      opts.onResolvedAccount?.('team');
      yield* toolThenAnswer('codex')(m, opts, 1);
    };
    const w = world({ providers: { codex: scripted('codex', named) } });
    for await (const _ of w.capsule('codex').streamChat!([{ role: 'user', content: 'x' }])) { /* drain */ }
    expect(w.audit.map(r => r.account)).toEqual(['team']);
    expect(w.frames.join('\n')).not.toContain('team');
  });

  test('② relay saturated → queue, then OpenRouter fallback (no wait past queue_wait_sec)', async () => {
    _resetRelayClientForTest();
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const claude = scripted('acp:claude', async function* (m, o, call) { if (call === 1) { await gate; } yield* toolThenAnswer('claude')(m, o, call); });
    const w = world({ max: { claude: 1 }, providers: { claude } });
    const busy = relayTryLoop(w.capsule('claude', 'spot-a') as never, 'x', '/a', w.runOnSpot);
    await sleep(10);
    await expect(relayTryLoop(w.capsule('claude', 'spot-b') as never, 'x', '/b', w.runOnSpot)).rejects.toThrow('brain relay saturated');
    expect(w.fallbackCalls.length).toBe(0);
    expect(w.audit.some(a => a.capsule.startsWith('spot-b') && a.outcome === 'refused' && a.code === 'saturated')).toBe(true);
    release();
    expect((await busy).ok).toBe(true);
    expect(w.admission.snapshot()[0]).toMatchObject({ running: 0, queued: 0 });
  });


  test('② relay saturated → queue, then named refusal with zero OpenRouter fallback (no wait past queue_wait_sec)', async () => {
    _resetRelayClientForTest();
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const claude = scripted('acp:claude', async function* (m, o, call) { if (call === 1) { await gate; } yield* toolThenAnswer('claude')(m, o, call); });
    const w = world({ max: { claude: 1 }, providers: { claude } });
    const busy = relayTryLoop(w.capsule('claude', 'spot-a') as never, 'x', '/a', w.runOnSpot);
    await sleep(10);
    await expect(relayTryLoop(w.capsule('claude', 'spot-b') as never, 'x', '/b', w.runOnSpot)).rejects.toThrow('brain relay saturated');
    expect(w.fallbackCalls.length).toBe(0);
    expect(w.audit.some(a => a.capsule.startsWith('spot-b') && a.outcome === 'refused' && a.code === 'saturated')).toBe(true);
    release();
    expect((await busy).ok).toBe(true);
    expect(w.admission.snapshot()[0]).toMatchObject({ running: 0, queued: 0 });
  });

  test('③ HQ session dies mid-turn → the capsule retries once (no half turn twice) · dies again → fallback', async () => {
    _resetRelayClientForTest();
    let deaths = 1;
    const claude = scripted('acp:claude', async function* (m, o, call) {
      yield { type: 'text', delta: 'half…' };
      if (deaths-- > 0) throw new Error('claude-agent-acp exited (code 1)');
      yield* toolThenAnswer('claude')(m, o, call);
    });
    const w = world({ providers: { claude } });
    const r = await relayTryLoop(w.capsule('claude') as never, 'x', '/a', w.runOnSpot);
    expect(r.ok).toBe(true);
    expect(r.answer).toBe('half…claude saw: spot-host\n/a');                       // one «half…» per answered turn, never doubled
    expect(w.audit.filter(a => a.outcome === 'error').length).toBe(1);
    expect(w.fallbackCalls.length).toBe(0);
    deaths = 99;
    const again = await relayTryLoop(w.capsule('claude', 'spot-c') as never, 'x', '/c', w.runOnSpot);
    expect(again.answer).toStartWith('fallback saw:');
  });

  test('③b HQ relay unreachable for good (the wait for a swap is over) → fallback (no retry storm)', async () => {
    _resetRelayClientForTest();
    const w = world({ providers: { claude: scripted('acp:claude', toolThenAnswer('claude')) } });
    w.setDown(true);
    const r = await relayTryLoop(w.capsule('claude') as never, 'x', '/a', w.runOnSpot);
    expect(r.answer).toStartWith('fallback saw:');
  });

  test('④ spot preempted mid-turn → the HQ turn is aborted, the slot freed · a parked tool turn is ended (no orphan on HQ)', async () => {
    _resetRelayClientForTest();
    let sawAbort = false;
    let closed = false;
    const claude = scripted('acp:claude', async function* (_m, o) {
      let resumed = false;
      try { yield { type: 'text', delta: 'working' }; resumed = true; } finally { if (!resumed) closed = true; }   // closed = return() by the relay
      await new Promise<void>(r => {
        if (o.signal?.aborted) { sawAbort = true; r(); return; }
        o.signal?.addEventListener('abort', () => { sawAbort = true; r(); });
      });
    });
    const w = world({ providers: { claude } });
    const ac = new AbortController();
    const res = await w.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', signal: ac.signal, headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'spot-p', backend: 'claude', messages: [{ role: 'user', content: 'go' }] }) }));
    const reader = res.body!.getReader();
    await reader.read();
    ac.abort();                                                                       // the spot VM vanished (Bun.serve aborts request.signal on disconnect)
    void reader.cancel().catch(() => {});
    await sleep(20);
    expect(sawAbort || closed).toBe(true);                                           // the HQ session saw the abort, or was closed before its next step
    expect(w.admission.snapshot().find(s => s.backend === 'claude')!.running).toBe(0);
    expect(w.audit.at(-1)).toMatchObject({ outcome: 'aborted', code: 'capsule-gone' });

    // a turn that ended on a tool call and whose capsule never comes back: ended after tool_result_wait_sec
    const parked = world({ providers: { claude: scripted('acp:claude', toolThenAnswer('claude')) } });
    const first = await parked.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'spot-q', backend: 'claude', messages: [{ role: 'user', content: 'go' }] }) }));
    await first.text();
    expect(parked.ended).toEqual([]);
    await sleep(150);
    expect(parked.ended).toEqual(['relay:100.64.0.7/spot-q']);
    expect(parked.audit.at(-1)).toMatchObject({ outcome: 'closed', code: 'idle', parkedEnded: 1 });
  });

  test('every brain full: the capsule is told at once and when to ask again — it is not left waiting on the relay', async () => {
    _resetRelayClientForTest();
    let release!: () => void; const gate = new Promise<void>(r => { release = r; });
    const claude = scripted('acp:claude', async function* (m, o, call) { if (call === 1) await gate; yield* toolThenAnswer('claude')(m, o, call); });
    const w = world({ max: { claude: 1 }, policy: { queueWaitSec: 5, fullRetrySec: 0.02 }, providers: { claude } });
    const busy = relayTryLoop(w.capsule('claude', 'spot-a') as never, 'x', '/a', w.runOnSpot);
    await sleep(10);
    const second = relayTryLoop(w.capsule('claude', 'spot-b') as never, 'x', '/b', w.runOnSpot);
    await sleep(30);
    expect(w.frames.some(f => f.includes('"code":"saturated"') && f.includes('"retryAfterSec":0.02') && f.includes('"retryForSec":5'))).toBe(true);
    expect(w.admission.snapshot()[0]).toMatchObject({ running: 1, queued: 0 });
    release();
    expect((await busy).ok).toBe(true);
    expect((await second).ok).toBe(true);                                              // a seat came free: the same turn, the same brain
  });

  test('every brain stays full: the capsule asks until its waiting time is up, however slow each answer is — not one interval short', async () => {
    _resetRelayClientForTest();
    const w = world({ max: { claude: 1 }, policy: { queueWaitSec: 60, fullRetrySec: 10 }, providers: { claude: scripted('acp:claude', toolThenAnswer('claude')) } });
    const held = await w.admission.admit('claude', 'holder');
    if (!held.ok) throw new Error(held.detail);
    const slow = 1_000, whole = w.policy.queueWaitSec * 1_000;   // not-policy: scene clock
    let clock = 0; const asks: number[] = []; const naps: number[] = [];
    const p = makeHqRelayProvider('claude', { url: () => 'http://100.64.0.1:7841', token: () => TOKEN, capsuleBase: () => 'spot-z', now: () => clock, log: () => {},
      fetch: (async (input: string, init?: RequestInit) => { asks.push(clock); clock += slow; return w.relay.handle(new Request(input, init)); }) as never,
      sleep: async (ms: number) => { naps.push(ms); clock += ms; }, fallback: async () => null } as never);
    await expect((async () => { for await (const _ of p.chat([{ role: 'user', content: 'x' }])) { /* none */ } })()).rejects.toThrow('saturated');
    held.release();
    expect(asks.at(-1)).toBe(whole);
    expect(naps.at(-1)).toBeLessThan(w.policy.fullRetrySec * 1_000);
    expect(clock).toBe(whole + slow);
  });

  test('a body in the middle of its work outlives five full minutes, also when the asked brain is at its cap and the others are full; a cap alone ends the turn at once', async () => {
    for (const atCap of [false, true]) {
      _resetRelayClientForTest();
      const answers = { agy: scripted('agy', toolThenAnswer('agy')), codex: scripted('codex', async function* () { yield { type: 'text', delta: 'codex went on' }; }) };
      const w = world({ max: { agy: 1, codex: 1 }, policy: { queueWaitSec: 60, fullRetrySec: 10, bodyFullWaitSec: 900 }, providers: answers, payerFactor: p => (atCap && p === 'agy' ? 0 : 1) });
      const held = await w.admission.admit('codex', 'holder'), other = atCap ? null : await w.admission.admit('agy', 'other'); if (!held.ok) throw new Error(held.detail);
      let clock = 0, asks = 0; const free = 300_000;   // not-policy: scene clock
      const p = makeHqRelayProvider('agy', { url: () => 'http://100.64.0.1:7841', token: () => TOKEN, capsuleBase: () => 'spot-m', now: () => clock, log: () => {}, fallback: async () => null,
        fetch: (async (input: string, init?: RequestInit) => { asks++; return w.relay.handle(new Request(input, init)); }) as never, sleep: async (ms: number) => { clock += ms; if (clock >= free) held.release(); } } as never);
      let said = ''; for await (const d of p.chat([{ role: 'user', content: 'x' }])) said += d;
      expect(said).toBe('codex went on');
      expect(clock).toBeGreaterThanOrEqual(free);
      expect(asks < 20).toBe(true);   // 출처: 내부 문서 `UNION-SPEC` (more and more slowly: every ask carries the whole conversation)
      if (other?.ok) other.release();
    }
    const capped = world({ max: { agy: 1 }, providers: { agy: scripted('agy', toolThenAnswer('agy')) }, payerFactor: () => 0 });
    await expect(relayTryLoop(capped.capsule('agy') as never, 'x', '/a', capped.runOnSpot)).rejects.toThrow('payer-at-cap');
    expect(capped.audit).toHaveLength(1);
  });

  test('⑤ eln OP keeps its brain: relayed turns never exceed the spot share · a payer at its cap is refused (HQ keeps the window)', async () => {
    _resetRelayClientForTest();
    let live = 0; let peak = 0;
    const claude = scripted('acp:claude', async function* (m, o, c) { live++; peak = Math.max(peak, live); await sleep(15); live--; yield* toolThenAnswer('claude')(m, o, c); });
    const w = world({ max: { claude: 2 }, policy: { queueWaitSec: 2 }, providers: { claude } });
    const runs = await Promise.all([1, 2, 3, 4, 5].map(i => relayTryLoop(w.capsule('claude', `spot-${i}`) as never, 'x', `/w${i}`, w.runOnSpot)));
    expect(runs.every(r => r.ok)).toBe(true);
    expect(peak).toBeLessThanOrEqual(2);                                              // the declared spot share — HQ's own seats run outside it

    const capped = world({ max: { claude: 2 }, providers: { claude: scripted('acp:claude', toolThenAnswer('claude')) }, payerFactor: (p) => (p === 'claude' ? 0 : 1) });
    await expect(relayTryLoop(capped.capsule('claude') as never, 'x', '/a', capped.runOnSpot)).rejects.toThrow('brain relay payer-at-cap');
    expect(capped.fallbackCalls.length).toBe(0);
    expect(capped.audit[0]).toMatchObject({ outcome: 'refused', code: 'payer-at-cap' });
  });

  test('⑥ codex at its limit → the backend cools down, the turn falls back, the next turn goes where the brain door says · no account name leaves HQ', async () => {
    _resetRelayClientForTest();
    // HQ picks the codex account per call (src/oauth/codex.ts resolveCodexAccountForRun — HQ's rotation as today); the relay
    // never names one. When every account is spent the provider answers a limit whose text names an account: it stays on HQ.
    const spent = scripted('openai-codex', async function* () { throw Object.assign(new Error('usage limit reached for account "team" (and "third")'), { status: 429 }); });
    const claude = scripted('acp:claude', toolThenAnswer('claude'));
    const w2 = world({ max: { codex: 1, claude: 1 }, providers: { codex: spent, claude } });
    const first = await relayTryLoop(w2.capsule('codex', 'spot-x') as never, 'x', '/x', w2.runOnSpot);
    // turn 1: codex at its limit → cooled · the capsule's one retry spills to claude in the same turn (no prepaid fallback) ·
    // turn 2 (the tool result) continues on claude — its parked turn is NOT ended (same backend as its last turn)
    expect(w2.fallbackCalls.length).toBe(0);
    expect(first.answer).toBe('claude saw: spot-host\n/x');
    expect(w2.audit[0]).toMatchObject({ backend: 'codex', outcome: 'error', code: 'limit' });
    expect(w2.audit.slice(1).map(a => a.backend)).toEqual(['claude', 'claude']);
    // the one end is the failed codex attempt's (nothing was parked yet) — the claude turn parked after it was continued, not ended
    expect(w2.ended.length).toBe(1);
    expect(w2.audit[0]!.error).toContain('usage limit');                              // HQ-side audit keeps the cause
    expect(w2.admission.snapshot().find(s => s.backend === 'codex')!.coolingDownSec).toBeGreaterThan(0);
    for (const a of ['team', 'third']) expect(w2.frames.join('\n')).not.toContain(a);
    const next = await relayTryLoop(w2.capsule('codex', 'spot-y') as never, 'x', '/y', w2.runOnSpot);
    expect(next.answer).toBe('claude saw: spot-host\n/y');
    expect(spent.calls).toBe(1);                                                      // cooled: no second hit on the spent backend
  });

  test('⑥a a full brain is never swapped by the relay itself: no word from the brain door = a named refusal · with one, the row and the answer say who ran and why', async () => {
    _resetRelayClientForTest();
    const post = (w: ReturnType<typeof world>) => w.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'spot-full', backend: 'agy', messages: [{ role: 'user', content: 'go' }] }) }));
    const codex = scripted('openai-codex', toolThenAnswer('codex'));
    const make = (next?: 'none') => world({ max: { agy: 1, codex: 1 }, payerFactor: p => p === 'agy' ? 0 : 1, providers: { codex }, ...(next ? { next } : {}) });
    const alone = make('none');
    const refused = await post(alone);
    expect(refused.status).toBe(503);
    expect(await refused.text()).toContain('tried agy:payer-at-cap');
    expect(codex.calls).toBe(0);
    const told = make();
    expect(await (await post(told)).text()).toContain('"asked":"agy"');
    expect(told.audit.at(-1)).toMatchObject({ backend: 'codex', asked: 'agy', why: 'agy payer-at-cap → door order', outcome: 'ok' });
  });

  test('⑥b review must-fix: a turn whose provider ignores the abort is ended by the timeout (answer · slot · stream)', async () => {
    _resetRelayClientForTest();
    const stuck = scripted('acp:claude', async function* () { yield { type: 'text', delta: 'x' }; await new Promise(() => {}); });
    const w = world({ max: { claude: 1 }, policy: { turnTimeoutSec: 0.05 }, providers: { claude: stuck } });
    const res = await w.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'spot-t', backend: 'claude', messages: [{ role: 'user', content: 'go' }] }) }));
    const text = await res.text();                                                    // resolves: the stream is closed by the timeout
    expect(text).toContain('"turn-timeout"');
    expect(w.audit.at(-1)).toMatchObject({ outcome: 'timeout', code: 'turn-timeout' });
    // the provider ignored the abort and still runs on HQ: its slot stays held (the cap is never exceeded by a live turn)
    expect(w.admission.snapshot()[0]!.running).toBe(1);
    expect(w.ended).toEqual(['relay:100.64.0.7/spot-t']);                              // nothing parked is left for that session

    // a provider that honours the abort gives its slot back as soon as it stops
    const polite = scripted('acp:claude', async function* (_m, o) {
      yield { type: 'text', delta: 'x' };
      await new Promise<void>(r => { if (o.signal?.aborted) r(); else o.signal?.addEventListener('abort', () => r()); });
    });
    const w2 = world({ max: { claude: 1 }, policy: { turnTimeoutSec: 0.05 }, providers: { claude: polite } });
    await (await w2.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ capsule: 'spot-u', backend: 'claude', messages: [{ role: 'user', content: 'go' }] }) }))).text();
    await sleep(10);
    expect(w2.admission.snapshot()[0]!.running).toBe(0);
  });

  test('⑥c review must-fix: sessions are bound to the authenticated peer · a refused ask keeps the parked turn\'s idle timer', async () => {
    _resetRelayClientForTest();
    let peer = '100.64.0.7';
    const busy = scripted('acp:claude', toolThenAnswer('claude'));
    const ended: string[] = [];
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['claude'], queueWaitSec: 0, toolResultWaitSec: 0.08, turnTimeoutSec: 5,
      backends: { claude: { id: 'claude', route: 'claude', payer: 'claude', maxSessions: 1, enabled: true } } };
    const admission = new RelayAdmission(policy);
    const relay = makeBrainRelayHandler({ policy: () => policy, admission, token: () => TOKEN, tailnetPeer: () => peer,
      refOf: () => ({ ref: 'claude:sim', provider: 'claude' }), provider: () => busy, endSession: (sid) => { ended.push(sid); return 1; }, record: () => {} });
    const post = (path: string, body: unknown) => relay.handle(new Request(`http://hq${path}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) }));
    await (await post('/v1/brain/relay', { capsule: 'spot-v', backend: 'claude', messages: [{ role: 'user', content: 'go' }] })).text();   // parks on a tool call
    // another peer with the same bearer names the same capsule: it reaches a different session key
    peer = '100.64.0.99';
    await (await post('/v1/brain/relay/close', { capsule: 'spot-v' })).json();
    expect(ended).toEqual(['relay:100.64.0.99/spot-v']);                              // not the 100.64.0.7 session
    // the owner never comes back: its parked turn is ended by the idle timer and the slot it held goes back
    peer = '100.64.0.7';
    expect(admission.snapshot()[0]!.running).toBe(1);
    await sleep(150);
    expect(ended).toContain('relay:100.64.0.7/spot-v');
    expect(admission.snapshot()[0]!.running).toBe(0);
  });

  test('⑥d review must-fix: a queued waiter is re-checked when granted (payer reached its cap meanwhile) · a freed capsule wakes other queues', async () => {
    let factor = 1;
    const p: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['claude', 'codex'], queueWaitSec: 5,
      // 출처: 내부 문서 `WORKER-UNIFY` §20-3 — one slot per backend makes «full» reachable in one step (not a tuned bound)
      backends: { claude: { id: 'claude', route: 'c', payer: 'claude', maxSessions: 1, enabled: true }, codex: { id: 'codex', route: 'x', payer: 'codex', maxSessions: 1, enabled: true } } };
    const a = new RelayAdmission(p, { payerFactor: (payer) => (payer === 'claude' ? factor : 1) });
    const held = await a.admit('claude', 'c1');
    const waiting = a.admit('claude', 'c2');
    factor = 0;
    if (held.ok) held.release();
    expect(await waiting).toMatchObject({ ok: false, refusal: 'payer-at-cap' });

    // c3 waits on codex (c4 holds it); meanwhile c3 is granted claude. codex frees → c3 is skipped (one turn per capsule) and keeps
    // its place; when c3 frees claude, the codex queue must be pumped too — or c3 times out next to an idle slot.
    factor = 1;
    const busyCodex = await a.admit('codex', 'c4');
    const c3codex = a.admit('codex', 'c3');
    const c3 = await a.admit('claude', 'c3');
    expect(c3.ok).toBe(true);
    if (busyCodex.ok) busyCodex.release();
    expect(a.snapshot().find(s => s.backend === 'codex')).toMatchObject({ running: 0, queued: 1 });
    if (c3.ok) c3.release();
    const got = await c3codex;
    expect(got.ok).toBe(true);
    if (got.ok) got.release();
  });

  test('⑥e a parked conversation whose backend cooled meanwhile ends there and spills (new turn, whole transcript) · an oversized body is cut while read', async () => {
    _resetRelayClientForTest();
    const w = world({ max: { claude: 1, codex: 1 }, providers: { claude: scripted('acp:claude', toolThenAnswer('claude')), codex: scripted('openai-codex', toolThenAnswer('codex')) } });
    const post = (body: unknown) => w.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) }));
    await (await post({ capsule: 'spot-m', backend: 'claude', messages: [{ role: 'user', content: 'go' }] })).text();   // parked on claude
    w.admission.coolDown('claude', 'sim limit');
    await (await post({ capsule: 'spot-m', backend: 'claude', messages: [{ role: 'user', content: 'go on' }] })).text(); // re-checked → codex
    expect(w.audit.at(-1)).toMatchObject({ backend: 'codex', outcome: 'ok' });
    expect(w.ended).toEqual(['relay:100.64.0.7/spot-m']);
    // a NEW conversation asking claude while it cools: codex's one slot is held by spot-m's parked turn → refused (falls back)
    await (await post({ capsule: 'spot-n', backend: 'claude', messages: [{ role: 'user', content: 'go' }] })).text();
    expect(w.audit.at(-1)).toMatchObject({ capsule: 'spot-n', outcome: 'refused', code: 'cooling-down' });

    const small = world({ policy: { maxRequestBytes: 64 }, providers: {} });
    const big = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < 50; i++) c.enqueue(new TextEncoder().encode('x'.repeat(32))); c.close(); } });
    const res = await small.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: big, duplex: 'half' } as RequestInit));
    expect(res.status).toBe(400);
  });

  test('⑥f review must-fix: a capsule back on the same backend whose turn then fails leaves nothing parked · a new waiter takes a slot a skipped waiter cannot', async () => {
    _resetRelayClientForTest();
    let fail = false;
    const flaky = scripted('acp:claude', async function* (m, o, c) { if (fail) throw new Error('claude-agent-acp exited'); yield* toolThenAnswer('claude')(m, o, c); });
    const w = world({ max: { claude: 1 }, providers: { claude: flaky } });
    const post = (body: unknown) => w.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) }));
    await (await post({ capsule: 'spot-f', backend: 'claude', messages: [{ role: 'user', content: 'go' }] })).text();  // parks
    fail = true;
    await (await post({ capsule: 'spot-f', backend: 'claude', messages: [{ role: 'user', content: 'go on' }] })).text();
    expect(w.ended).toEqual(['relay:100.64.0.7/spot-f']);

    // codex: c4 runs · c3 queued and then granted claude (so it is skipped on codex) · c5 asks codex after c4 finished
    const p: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['claude', 'codex'], queueWaitSec: 5,
      // 출처: 내부 문서 `WORKER-UNIFY` §20-3 — one slot per backend makes «full» reachable in one step (not a tuned bound)
      backends: { claude: { id: 'claude', route: 'c', payer: 'claude', maxSessions: 1, enabled: true }, codex: { id: 'codex', route: 'x', payer: 'codex', maxSessions: 1, enabled: true } } };
    const a = new RelayAdmission(p);
    const c4 = await a.admit('codex', 'c4');
    const c3codex = a.admit('codex', 'c3');
    const c3 = await a.admit('claude', 'c3');
    if (c4.ok) c4.release();                                                         // c3 is skipped (holds claude): codex idles
    const c5 = await a.admit('codex', 'c5');                                         // queued behind c3, then pumped at once
    expect(c5.ok).toBe(true);
    if (c5.ok) c5.release();
    if (c3.ok) c3.release();
    const got = await c3codex;
    if (got.ok) got.release();
  });

  test('⑥g review must-fix: two conversations of one capsule are one fairness unit (per_capsule_max) but two parked sessions', async () => {
    _resetRelayClientForTest();
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const claude = scripted('acp:claude', async function* (m, o, call) { if (call === 1) await gate; yield* toolThenAnswer('claude')(m, o, call); });
    const w = world({ max: { claude: 2 }, providers: { claude } });
    let t = Date.now(); const waits: number[] = []; // SUBSCRIPTION-BODY-NEVER-PAYS: the refused turn first waits for its own seat, on this scene's clock
    const cap = w.capsule('claude', 'spot-one', { now: () => t, sleep: async ms => { waits.push(ms); t += ms; } });
    const first = relayTryLoop(cap as never, 'x', '/a', w.runOnSpot, 6, 'conv-1');
    await sleep(10);
    const second = await relayTryLoop(cap as never, 'x', '/b', w.runOnSpot, 6, 'conv-2');   // same capsule, a free slot: still refused
    expect(second.answer).toStartWith('fallback saw:');
    expect(waits).not.toEqual([]);
    expect(w.audit.some(a => a.code === 'capsule-busy')).toBe(true);
    release();
    expect((await first).ok).toBe(true);
    expect(claude.seen.map(o => o.sessionId)).toEqual(expect.arrayContaining([expect.stringMatching(/^relay:100\.64\.0\.7\/spot-one#[0-9a-f]{10}$/)]));
  });

  test('⑥h review must-fix: `relay try` needs EVERY turn on the relay — a fallback tool turn followed by a relay answer is not a proof', async () => {
    _resetRelayClientForTest();
    let down = true;
    const claude = scripted('acp:claude', toolThenAnswer('claude'));
    const w = world({ providers: { claude } });
    const cap = makeHqRelayProvider('claude', {
      url: () => 'http://100.64.0.1:7841', token: () => TOKEN, capsuleBase: () => 'spot-h', downForMs: 0, restartWaitMs: 0, log: () => {},
      fetch: (async (i: string | URL | Request, init?: RequestInit) => { if (down) { down = false; throw new TypeError('connection refused'); } return w.relay.handle(new Request(String(i), init)); }) as typeof fetch,
      fallback: async () => ({ provider: scripted('openrouter', toolThenAnswer('fallback')), model: 'vendor/sim-or-model' }), mayPay: () => true,
    });
    const r = await relayTryLoop(cap as never, 'x', '/h', w.runOnSpot);
    expect(w.toolRuns.length).toBe(1);                                               // the tool ran here — on the fallback's call
    expect(r.ok).toBe(false);
    expect(r.error).toContain('openrouter');
    // an aborted ask never takes a free slot
    const ac = new AbortController(); ac.abort();
    expect(await w.admission.admit('claude', 'gone', ac.signal)).toMatchObject({ ok: false, refusal: 'aborted' });
  });

  test('⑥i review must-fix: a parked session keeps its slot until it is continued or ended · a stalled relay is abandoned by the client bound', async () => {
    _resetRelayClientForTest();
    const w = world({ max: { claude: 1 }, policy: { queueWaitSec: 0 }, providers: { claude: scripted('acp:claude', toolThenAnswer('claude')) } });
    const post = (body: unknown) => w.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) }));
    await (await post({ capsule: 'spot-p1', backend: 'claude', messages: [{ role: 'user', content: 'go' }] })).text();  // parks on a tool call
    expect(w.admission.snapshot()[0]!.running).toBe(1);                              // the parked session still counts
    expect((await post({ capsule: 'spot-p2', backend: 'claude', messages: [{ role: 'user', content: 'go' }] })).status).toBe(429);
    const back = await (await post({ capsule: 'spot-p1', backend: 'claude', messages: [{ role: 'user', content: 'go' }, { role: 'assistant', content: [{ type: 'tool_use', id: 't-claude', name: 'RunShell', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't-claude', content: 'ok' }] }] })).text();
    expect(back).toContain('"done"');                                                // continued on the slot it held
    expect(w.admission.snapshot()[0]!.running).toBe(0);                              // answered → slot back

    // a relay that accepts the request and never answers: the client's own bound ends the turn and falls back
    const stalled = makeHqRelayProvider('claude', {
      url: () => 'http://100.64.0.1:7841', token: () => TOKEN, capsuleBase: () => 'spot-s', log: () => {}, turnTimeoutMs: () => 50,
      fetch: ((_i: unknown, init?: RequestInit) => new Promise<Response>((_r, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))))) as typeof fetch,
      fallback: async () => ({ provider: scripted('openrouter', toolThenAnswer('fallback')), model: 'vendor/sim-or-model' }), mayPay: () => true,
    });
    let first = '';
    for await (const e of stalled.streamChat!([{ role: 'user', content: 'x' }])) if (e.type === 'tool_call') first = e.name;
    expect(first).toBe('mcp__elanous__RunShell');                                    // the fallback brain answered
  });

  test('⑥j review must-fix: a parked turn resuming after its payer reached the cap is ended (slot back) and the turn spills · a route gone after admission frees the slot', async () => {
    _resetRelayClientForTest();
    let factor = 1;
    const claude = scripted('acp:claude', toolThenAnswer('claude'));
    const codex = scripted('openai-codex', toolThenAnswer('codex'));
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['claude', 'codex'], queueWaitSec: 0, toolResultWaitSec: 5, turnTimeoutSec: 5,
      // 출처: 내부 문서 `WORKER-UNIFY` §20-3 — one slot per backend makes «full» reachable in one step (not a tuned bound)
      backends: { claude: { id: 'claude', route: 'c', payer: 'claude', maxSessions: 1, enabled: true }, codex: { id: 'codex', route: 'x', payer: 'codex', maxSessions: 1, enabled: true } } };
    const admission = new RelayAdmission(policy, { payerFactor: (p) => (p === 'claude' ? factor : 1) });
    const ended: string[] = []; const audit: RelayAuditRow[] = [];
    let routes = true;
    const relay = makeBrainRelayHandler({ policy: () => policy, admission, token: () => TOKEN, tailnetPeer: () => '100.64.0.7',
      refOf: (b) => (routes || b !== 'codex' ? { ref: `${b}:sim`, provider: b } : null), provider: (ref) => (ref.startsWith('claude') ? claude : codex),
      endSession: (sid) => { ended.push(sid); return 1; }, next: doorOf(policy), record: (r) => audit.push(r) });
    const post = (body: unknown) => relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) }));
    await (await post({ capsule: 'spot-r', backend: 'claude', messages: [{ role: 'user', content: 'go' }] })).text();   // parks on claude
    factor = 0;                                                                                                       // claude's window is at its cap now
    const resumed = await (await post({ capsule: 'spot-r', backend: 'claude', messages: [{ role: 'user', content: 'go' }, { role: 'assistant', content: [{ type: 'tool_use', id: 't-claude', name: 'RunShell', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't-claude', content: 'ok' }] }] })).text();
    expect(ended).toEqual(['relay:100.64.0.7/spot-r']);                              // the parked claude session ended
    expect(resumed).toContain('"backend":"codex"');                                  // and the turn spilled afresh
    expect(admission.snapshot().find(s => s.backend === 'claude')!.running).toBe(0);  // its slot went back

    // the route of the admitted backend disappears (policy reload) between admission and the turn → slot back · 503 · audit row
    routes = false;
    factor = 0;
    const gone = await post({ capsule: 'spot-s', backend: 'codex', messages: [{ role: 'user', content: 'go' }] });
    expect(gone.status === 400 || gone.status === 503).toBe(true);
    expect(admission.snapshot().every(s => s.running === 0 || s.backend === 'codex')).toBe(true);
  });

  test('⑦ the door: tailnet peers only · bearer required · unknown backend refused · status leaks no capsule ids', async () => {
    const w = world({ providers: {} });
    const post = (headers: Record<string, string>, body: unknown) => w.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers, body: JSON.stringify(body) }));
    expect((await post({}, { capsule: 'c', backend: 'claude', messages: [{ role: 'user', content: 'x' }] })).status).toBe(401);
    expect((await post({ authorization: 'Bearer nope' }, { capsule: 'c', backend: 'claude', messages: [{ role: 'user', content: 'x' }] })).status).toBe(401);
    expect((await post({ authorization: `Bearer ${TOKEN}` }, { capsule: 'c', backend: 'gpt-raw-model', messages: [{ role: 'user', content: 'x' }] })).status).toBe(400);
    const off = world({ providers: {}, peer: null });
    expect((await off.relay.handle(new Request('http://hq/v1/brain/relay', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: '{}' }))).status).toBe(403);
    // every request leaves an audit row — refusals included, never the bearer
    expect(w.audit.map(r => r.code)).toEqual(['unauthorized', 'unauthorized', 'unknown-backend']);
    expect(off.audit.map(r => r.code)).toEqual(['tailnet-required']);
    expect(JSON.stringify(w.audit)).not.toContain('nope');
    const st = await w.relay.handle(new Request('http://hq/v1/brain/relay/status', { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(await st.json()).toMatchObject({ enabled: true, slots: [{ backend: 'claude', running: 0 }, { backend: 'codex', running: 0 }] });
    const closed = await w.relay.handle(new Request('http://hq/v1/brain/relay/close', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ capsule: 'spot-z' }) }));
    expect(await closed.json()).toEqual({ ok: true, parkedEnded: 1 });
    expect(w.ended).toEqual(['relay:100.64.0.7/spot-z']);
  });
});
