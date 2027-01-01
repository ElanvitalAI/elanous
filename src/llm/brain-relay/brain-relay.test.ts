// HQ-ACP-RELAY — policy · admission · pin (pure parts). Scenes = brain-relay.sim.test.ts.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { join } from 'node:path';
import { catalogRoute, routePayerKey } from '../../kit/resource-facts/llm-catalog';
import { RelayAdmission } from './admission';
import { liveRelayRef, loadRelayPolicy, parseHqRelayRef, parseRelayPolicy, relayBrainFor, relayRefOf, RELAY_OFF, type RelayPolicy } from './policy';
import { readRelayUrl, relayPinFacts } from './serve-facts';
import { startBrainRelay } from './serve';
import { makeBrainRelayHandler } from './server';
import { accountPinFor, relayPin } from '../../kit/fleet-conductor/graph-nodes';
import { loadFleetConductorPolicy } from '../../kit/fleet-conductor/graph-nodes';
import { isJsonRpcRequestError } from '../../acp/acp-client-link';

const ROOT = join(import.meta.dir, '../../..');

function policy(over: Partial<RelayPolicy> = {}, max: Record<string, number> = { claude: 1, codex: 1 }): RelayPolicy {
  const backends = Object.fromEntries(Object.entries(max).map(([id, m]) => [id, { id, route: `${id}-route`, payer: id, maxSessions: m, enabled: m > 0 }]));
  return { ...RELAY_OFF, enabled: true, order: Object.keys(max), backends, queueWaitSec: 0.05, ...over };
}

describe('policy', () => {
  test('the paid batch maximum has no fallback when absent or invalid', () => {
    const read = (value?: unknown) => parseRelayPolicy({ hq_relay: { backends: {}, ...(value === undefined ? {} : { paid_batch_max_usd: value }) } }).policy.paidBatchMaxUsd;
    expect(read()).toBeUndefined();
    expect(read('5')).toBeUndefined();
    expect(read(-1)).toBeUndefined();
    expect(read(Infinity)).toBeUndefined();
    expect(read(5)).toBe(5); // Source: .rules/30-harness/testing-gates.md — synthetic policy value
    const together = (value: unknown) => parseRelayPolicy({ hq_relay: { backends: {}, paid_batches_per_server: value } }).policy.paidBatchesPerServer;
    expect([together(undefined), together(0), together(1.5), together('3'), together(3)]).toEqual([undefined, undefined, undefined, undefined, 3]);
  });
  test('the live relay uses the order declared by the policy pack', () => {
    const file = join(ROOT, 'graphs/policies/llm/mix.yaml');
    const r = loadRelayPolicy(file);
    expect(r.errors).toEqual([]);
    expect(r.policy.enabled).toBe(true);
    expect(r.policy.order).toEqual(parse(readFileSync(file, 'utf8')).hq_relay.order);
    expect(r.policy.fallbackProvider).toBe('openrouter');
    for (const id of r.policy.order) expect(r.policy.backends[id]!.maxSessions).toBeGreaterThan(0);
  });
  test('tool seat policy reads defaults, overrides and invalid values', () => {
    const defaults = parseRelayPolicy({ hq_relay: { backends: {} } });
    expect([defaults.policy.toolSeatKeepSec, defaults.policy.toolSeatLentMax]).toEqual([60, 16]);
    const configured = parseRelayPolicy({ hq_relay: { backends: {}, tool_seat_keep_sec: 25, tool_seat_lent_max: 4 } });
    expect([configured.policy.toolSeatKeepSec, configured.policy.toolSeatLentMax]).toEqual([25, 4]);
    const invalid = parseRelayPolicy({ hq_relay: { backends: {}, tool_seat_keep_sec: -1, tool_seat_lent_max: -1 } });
    expect(invalid.errors.join(' ')).toContain('hq_relay.tool_seat_keep_sec');
    expect(invalid.errors.join(' ')).toContain('hq_relay.tool_seat_lent_max');
  });
  test('absent block = off · bad keys named · order names only declared backends', () => {
    expect(parseRelayPolicy({ version: 1 }).policy.enabled).toBe(false);
    const r = parseRelayPolicy({ hq_relay: { order: ['claude', 'ghost'], backends: { claude: { route: 'claude-acp', payer: 'claude', max_sessions: -1 } }, queue_wait_sec: 'x' } }, 'm.yaml');
    expect(r.errors.join(' | ')).toContain('m.yaml hq_relay.backends.claude.max_sessions');
    expect(r.errors.join(' | ')).toContain('«ghost» is not a declared backend');
    expect(r.errors.join(' | ')).toContain('hq_relay.queue_wait_sec');
  });
  test('RELAY-AGY-HYDROGEN: the agy relay backend thinks on the agy Gemini pool (hydrogen), not the Claude/GPT pool', () => {
    const r = loadRelayPolicy(join(ROOT, 'graphs/policies/llm/mix.yaml'));
    const agy = r.policy.backends.agy;
    expect(agy?.payer).toBe(routePayerKey(catalogRoute(agy!.route))); // The backend burns its model's pool.
    const ref = liveRelayRef(agy!);
    expect(ref.provider).toBe('agy');
    expect(ref.ref).toMatch(/^agy:gemini-4-hydrogen-/);
  });
  test('route → ref: an ACP route is <cli>:<model> · any other is the model id', () => {
    expect(relayRefOf({ provider: 'claude', channel: 'acp', modelId: 'opus' })).toBe('claude:opus');
    expect(relayRefOf({ provider: 'openai-codex', channel: 'cli', modelId: 'gpt-x' })).toBe('gpt-x');
  });
  test('capsule ref = hq:<backend> only (the capsule never names a model)', () => {
    expect(parseHqRelayRef('hq:claude')).toEqual({ backend: 'claude' });
    expect(parseHqRelayRef('hq:claude:opus')).toBeNull();
    expect(parseHqRelayRef('claude:opus')).toBeNull();
  });
});

describe('admission', () => {
  test('cap per backend · FIFO queue · release hands the slot to the next waiter', async () => {
    const a = new RelayAdmission(policy({ queueWaitSec: 5 }));
    const first = await a.admit('claude', 'c1');
    expect(first.ok).toBe(true);
    const second = a.admit('claude', 'c2');
    expect(a.snapshot().find(s => s.backend === 'claude')).toMatchObject({ running: 1, queued: 1 });
    if (first.ok) first.release();
    const got = await second;
    expect(got.ok).toBe(true);
    if (got.ok) { expect(got.queuedAt).not.toBeNull(); got.release(); }
    expect(a.snapshot().find(s => s.backend === 'claude')).toMatchObject({ running: 0, queued: 0 });
  });
  test('full past queue_wait_sec = saturated · no queue asked = saturated at once', async () => {
    const a = new RelayAdmission(policy());
    const held = await a.admit('claude', 'c1');
    expect(await a.admit('claude', 'c2')).toMatchObject({ ok: false, refusal: 'saturated' });
    expect(await a.admit('claude', 'c3', undefined, { queue: false })).toMatchObject({ ok: false, refusal: 'saturated' });
    if (held.ok) held.release();
  });
  test('payer at cap · cooling down · one capsule one turn · unknown · off', async () => {
    const a = new RelayAdmission(policy({}, { claude: 2, codex: 1, agy: 0 }), { payerFactor: (p) => (p === 'codex' ? 0 : 1) });
    expect(await a.admit('codex', 'c1')).toMatchObject({ ok: false, refusal: 'payer-at-cap' });
    expect(await a.admit('agy', 'c1')).toMatchObject({ ok: false, refusal: 'disabled' });
    expect(await a.admit('ghost', 'c1')).toMatchObject({ ok: false, refusal: 'unknown-backend' });
    const one = await a.admit('claude', 'c1');
    expect(await a.admit('claude', 'c1')).toMatchObject({ ok: false, refusal: 'capsule-busy' });
    if (one.ok) one.release();
    a.coolDown('claude', '429');
    expect(await a.admit('claude', 'c2')).toMatchObject({ ok: false, refusal: 'cooling-down' });
  });
  test('a capsule that goes away while queued leaves the queue', async () => {
    const a = new RelayAdmission(policy({ queueWaitSec: 5 }));
    const held = await a.admit('claude', 'c1');
    const ac = new AbortController();
    const waiting = a.admit('claude', 'c2', ac.signal);
    ac.abort();
    expect(await waiting).toMatchObject({ ok: false, refusal: 'aborted' });
    expect(a.snapshot().find(s => s.backend === 'claude')!.queued).toBe(0);
    if (held.ok) held.release();
  });
});

describe('fleet pin (SPOT · acp-hq-relay)', () => {
  const pick = (provider: string) => ({ verdict: 'credits', provider, account: null, model: 'vendor/sim-or-model', why: 'x' });
  test('the live fleet policy asks the relay for spot hosts, OpenRouter as the fallback', () => {
    const acc = loadFleetConductorPolicy().placement.account;
    expect(acc.preemptible).toEqual({ provider: 'acp-hq-relay', fallbackProvider: 'openrouter', providerEnv: 'ELANOUS_LLM_PROVIDER', modelEnv: 'ELANOUS_LLM_MODEL' });
  });
  test('relay up = hq:<backend> ⊕ URL, and no spare that costs credits — no credential name in the env', () => {
    const acc = loadFleetConductorPolicy().placement.account;
    const pin = accountPinFor(true, acc, pick, { url: 'http://100.64.0.9:7841', backend: 'claude', why: 'up' });
    expect(pin.env).toEqual({ ELANOUS_PAID_FALLBACK: '0', ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_BRAIN_RELAY_URL: 'http://100.64.0.9:7841' });
    expect(Object.keys(pin.env!).some(k => /TOKEN|KEY|AUTH|CODEX_HOME|CLAUDE_CONFIG/.test(k))).toBe(false);
    expect(pin.account).toBeNull();
  });
  test('no relay serving = the OpenRouter pin alone (as before) and the reason', () => {
    const acc = loadFleetConductorPolicy().placement.account;
    const pin = relayPin(acc.preemptible, pick, relayPinFacts(null, { ...policy(), bodies: { 'spot-capsule': 'remote' } }));
    expect(pin.env).toEqual({ ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'vendor/sim-or-model' });
    expect(pin.why).toContain('HQ relay not used: no relay serving on HQ');
    expect(relayPin(acc.preemptible, pick, { url: 'http://x;rm -rf/', backend: 'claude', why: '' }).env?.ELANOUS_LLM_MODEL).toBe('vendor/sim-or-model');
  });
  test('BRAIN-DOOR: hq_relay.bodies.spot-capsule off → the spot pin is the OpenRouter brain alone, with the reason', () => {
    const acc = loadFleetConductorPolicy().placement.account;
    const facts = relayPinFacts('http://100.64.0.9:7841', { ...policy(), bodies: { 'spot-capsule': 'off' } });
    expect(facts.url).toBeNull();
    const pin = relayPin(acc.preemptible, pick, facts);
    expect(pin.env).toEqual({ ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'vendor/sim-or-model' });
    expect(pin.why).toContain('hq_relay.bodies.spot-capsule is off');
    expect(relayPinFacts('http://100.64.0.9:7841', { ...policy(), bodies: { 'spot-capsule': 'remote' } })).toMatchObject({ backend: 'claude' });
  });
});

test('ACP v2 version mismatch (-32022) is asked again offering 1, like a JSON-RPC request error', () => {
  expect(isJsonRpcRequestError({ code: -32022 })).toBe(true);
  expect(isJsonRpcRequestError({ code: -32600 })).toBe(true);
  expect(isJsonRpcRequestError({ code: -32001 })).toBe(false);
});

test('a relay url file whose serving process is gone is not pinned (stale after a crash)', async () => {
  expect(readRelayUrl('http://100.64.0.1:7841\n4242\n', () => true)).toEqual({ url: 'http://100.64.0.1:7841', why: 'serving' });
  expect(readRelayUrl('http://100.64.0.1:7841\n4242\n', () => false).url).toBeNull();
  expect(readRelayUrl(null, () => true).why).toContain('not running');
  expect(readRelayUrl('http://100.64.0.1:7841\n', () => true).url).toBeNull();          // no pid: cannot tell it is alive
  expect(readRelayUrl('garbage;rm\n4242\n', () => true).url).toBeNull();
});

test('serve refuses a non-tailnet bind (0.0.0.0 · LAN) · loopback only when asked', async () => {
  await expect(startBrainRelay({ hostname: '0.0.0.0', port: 0, token: 't'.repeat(24), advertise: null })).rejects.toThrow('not a tailnet address');
  await expect(startBrainRelay({ hostname: '192.168.1.5', port: 0, token: 't'.repeat(24), advertise: null })).rejects.toThrow('not a tailnet address');
  await expect(startBrainRelay({ hostname: '127.0.0.1', port: 0, token: 't'.repeat(24), advertise: null })).rejects.toThrow('not a tailnet address');
  const s = await startBrainRelay({ hostname: '127.0.0.1', port: 0, token: 't'.repeat(24), advertise: null, allowLoopback: true });
  expect(s.url).toStartWith('http://127.0.0.1:');
  s.stop();
});

describe('BRAIN-DOOR — one brain door for every body (policy contract)', () => {
  test('the live mix.yaml routes the six remote body kinds through the relay', () => {
    const r = loadRelayPolicy(join(ROOT, 'graphs/policies/llm/mix.yaml'));
    expect(r.errors).toEqual([]);
    expect(r.policy.bodySpill).toEqual({ review: 'none' });
    expect(r.policy.bodies).toEqual({ 'spot-capsule': 'remote', 'fleet-capsule': 'remote', 'self-implement': 'remote', 'child-harness': 'remote', 'hand-mission': 'remote', review: 'remote' });
  });
  test('the relay policy rejects spill overrides outside review', () => {
    const { policy, errors } = parseRelayPolicy({ hq_relay: { backends: {}, bodies: {
      review: { mode: 'remote', spill: 'none' },
      'spot-capsule': { mode: 'remote', spill: 'none' },
    } } }, 'mix.yaml');
    expect(errors).toEqual(['mix.yaml hq_relay.bodies.spot-capsule.spill: only supported for review']);
    expect(policy.bodySpill).toEqual({ review: 'none' });
  });
  test('relayBrainFor: remote body → hq:<first backend> · on HQ only when `all` · off/unknown kind → its own brain', () => {
    const p = { ...policy({}, { claude: 1, codex: 1 }), bodies: { 'self-implement': 'remote', 'child-harness': 'all', 'hand-mission': 'off' } as const };
    expect(relayBrainFor(p, 'self-implement', false).model).toBe('hq:claude');
    expect(relayBrainFor(p, 'self-implement', true).model).toBeNull();
    expect(relayBrainFor(p, 'child-harness', true).model).toBe('hq:claude');
    expect(relayBrainFor(p, 'hand-mission', false).model).toBeNull();
    expect(relayBrainFor(p, 'unknown-body', false).why).toContain('is off');
    expect(relayBrainFor({ ...p, backends: { ...p.backends, claude: { ...p.backends.claude!, enabled: false } } }, 'self-implement', false).model).toBe('hq:codex');
    expect(parseRelayPolicy({ hq_relay: { backends: {}, bodies: { 'self-implement': 'sometimes' } } }).errors.join(' ')).toContain('hq_relay.bodies.self-implement');
  });
});

describe('RELAY-SEATS-PER-HOST-GROUP', () => {
  test('policy parses max_sessions_by_host_group and rejects invalid entries', () => {
    const live = loadRelayPolicy(join(ROOT, 'graphs/policies/llm/mix.yaml'));
    expect(live.errors).toEqual([]);
    expect(live.policy.backends.agy?.maxSessionsByHostGroup).toEqual({ spot: 3 });

    const bad = parseRelayPolicy({
      hq_relay: { backends: { agy: { route: 'relay.agy', payer: 'agy', max_sessions: 6, max_sessions_by_host_group: { spot: -1 } } } },
    }, 'm.yaml');
    expect(bad.errors.join(' | ')).toContain('m.yaml hq_relay.backends.agy.max_sessions_by_host_group.spot');
  });

  test('admission caps spot hosts while fixed hosts use remaining seats even with a spot waiter queued', async () => {
    const p = policy({ queueWaitSec: 5 }, { agy: 6 });
    const withGroup: RelayPolicy = {
      ...p,
      backends: { agy: { ...p.backends.agy!, maxSessionsByHostGroup: { spot: 3 } } },
    };
    const a = new RelayAdmission(withGroup);
    const heldSpot = await Promise.all(['s1', 's2', 's3'].map(c => a.admit('agy', c, undefined, { hostGroup: 'spot' })));
    expect(heldSpot.every(r => r.ok)).toBe(true);
    expect(await a.admit('agy', 's4', undefined, { queue: false, hostGroup: 'spot' })).toMatchObject({ ok: false, refusal: 'saturated' });
    const queuedSpot = a.admit('agy', 's5', undefined, { hostGroup: 'spot' });
    // A fixed host is not blocked even while a spot waiter is queued.
    const heldFixed = await Promise.all(['f1', 'f2', 'f3'].map(c => a.admit('agy', c, undefined, { queue: false, hostGroup: 'fixed' })));
    expect(heldFixed.every(r => r.ok)).toBe(true);
    if (heldSpot[0]?.ok) heldSpot[0].release();
    const gotSpot = await queuedSpot;
    expect(gotSpot.ok).toBe(true);
    if (gotSpot.ok) gotSpot.release();
    for (const r of [...heldSpot.slice(1), ...heldFixed]) if (r.ok) r.release();
  });

  test('admission does not bypass group cap when hostGroup is null or unknown, protecting fixed seats', async () => {
    const p = policy({ queueWaitSec: 0 }, { agy: 6 });
    const withGroup: RelayPolicy = {
      ...p,
      backends: { agy: { ...p.backends.agy!, maxSessionsByHostGroup: { spot: 3 } } },
    };
    const a = new RelayAdmission(withGroup);
    const heldNull = await Promise.all(['u1', 'u2'].map(c => a.admit('agy', c, undefined, { queue: false, hostGroup: null })));
    const heldUnknown = await a.admit('agy', 'u3', undefined, { queue: false, hostGroup: 'unknown' });
    expect(heldNull.every(r => r.ok)).toBe(true);
    expect(heldUnknown.ok).toBe(true);
    // 4th unknown/null request must be refused (3/3 spot-equivalent cap reached), leaving 3 seats for fixed.
    expect(await a.admit('agy', 'u4', undefined, { queue: false, hostGroup: null })).toMatchObject({ ok: false, refusal: 'saturated' });
    const heldFixed = await Promise.all(['f1', 'f2', 'f3'].map(c => a.admit('agy', c, undefined, { queue: false, hostGroup: 'fixed' })));
    expect(heldFixed.every(r => r.ok)).toBe(true);
    for (const r of [...heldNull, heldUnknown, ...heldFixed]) if (r.ok) r.release();
  });

  test('handler caps known spotKey and ledger-failure/unregistered peers at spot cap so fixed seats stay protected', async () => {
    const p = policy({ queueWaitSec: 0 }, { agy: 6 });
    const withGroup: RelayPolicy = {
      ...p,
      backends: { agy: { ...p.backends.agy!, maxSessionsByHostGroup: { spot: 3 } } },
    };
    const gates: Array<() => void> = [];
    const provider = {
      name: 'acp:agy',
      defaultModel: 'agy:',
      available: () => true,
      async *streamChat() {
        await new Promise<void>(resolve => gates.push(resolve));
        yield { type: 'text' as const, delta: 'ok' };
        yield { type: 'finish' as const, reason: 'stop' };
      },
    };
    const relay = makeBrainRelayHandler({
      policy: () => withGroup,
      admission: new RelayAdmission(withGroup),
      token: () => 'main-token',
      spotKey: (bearer) => (bearer === 'spot-secret' ? { backends: ['agy'] } : null),
      hostGroup: (peer) => {
        if (peer === '100.64.20.1' || peer === '100.64.20.2' || peer === '100.64.20.3') return 'fixed';
        if (peer === '100.64.99.1') throw new Error('ledger unreadable');
        return null; // unregistered peer
      },
      tailnetPeer: (req) => req.headers.get('x-peer'),
      refOf: (b) => (withGroup.backends[b] ? { ref: `${b}:sim`, provider: b } : null),
      provider: () => provider as never,
      endSession: () => 1,
      record: () => {},
    });
    const send = async (peer: string, capsule: string, bearer = 'main-token') => {
      const res = await relay.handle(new Request('http://127.0.0.1/v1/brain/relay', {
        method: 'POST',
        headers: { authorization: `Bearer ${bearer}`, 'x-peer': peer },
        body: JSON.stringify({ capsule, backend: 'agy', waits: true, messages: [{ role: 'user', content: 'hi' }] }),
      }));
      const reader = res.body?.getReader();
      if (reader) await reader.read();
      return { status: res.status, finish: async () => { while (reader && !(await reader.read()).done) { /* drain */ } } };
    };
    // 2 known-spot-key requests (with ledger throwing) + 2 unregistered peer requests → only 3 admitted, 4th refused!
    const r1 = await send('100.64.99.1', 's1', 'spot-secret');
    const r2 = await send('100.64.99.1', 's2', 'spot-secret');
    const r3 = await send('100.64.88.1', 'u1', 'main-token');
    const r4 = await send('100.64.88.2', 'u2', 'main-token');
    const fixed = await Promise.all(['100.64.20.1', '100.64.20.2', '100.64.20.3'].map((ip, i) => send(ip, `f${i}`)));
    while (gates.length) gates.shift()!();
    await Promise.all([r1, r2, r3, r4, ...fixed].map(r => r.finish()));
    expect([r1.status, r2.status, r3.status, r4.status]).toEqual([200, 200, 200, 429]);
    expect(fixed.map(r => r.status)).toEqual([200, 200, 200]);
  });
});

test('host-group seats include another relay generation', async () => {
  const p = policy({ queueWaitSec: 0 }, { agy: 6 });
  const withGroup: RelayPolicy = { ...p, backends: { agy: { ...p.backends.agy!, maxSessionsByHostGroup: { spot: 3 } } } };
  const a = new RelayAdmission(withGroup, { peerOccupancy: () => ({ backend: { agy: 2 }, payer: {}, groups: { agy: { spot: 2 } } }) });
  const spot = await a.admit('agy', 'spot1', undefined, { queue: false, hostGroup: 'spot' });
  expect(spot.ok).toBe(true);
  expect(await a.admit('agy', 'spot2', undefined, { queue: false, hostGroup: 'spot' })).toMatchObject({ ok: false, refusal: 'saturated' });
  const fixed = await a.admit('agy', 'fixed', undefined, { queue: false, hostGroup: 'fixed' });
  expect(fixed.ok).toBe(true);
  if (spot.ok) spot.release();
  if (fixed.ok) fixed.release();
});
