// HQ-RELAY-SESSIONS-AGY-FIRST ⊕ HQ-RELAY-AGY-20 — scene: the LIVE hq_relay policy (graphs/policies/llm/mix.yaml) under a 24-capsule burst.
// 🔗 내부 문서 `WORKER-UNIFY` §20 · contract docs/goals/HQ-RELAY-SESSIONS-AGY-FIRST.contract.yaml
//
// 12-11 12:11: 5 sessions (claude 2 · codex 2 · agy 1 · grok 1) → 24/210 turns «saturated» → GLM fallback. OP raised agy 1→6 · codex 2→3,
// kept claude 2 and put agy first. 12-11 21:4x (HQ-RELAY-AGY-20): +10 spots × ≤ 2 capsules → ~24 at once → agy 6 → 20. This scene reads the policy from the file (no literal session counts here) and drives the real
// RelayAdmission the way server.ts spills: the asked backend (relayBrainFor = the first enabled one), then the rest of hq_relay.order,
// each without queueing (queue:false · the spill an immediate refusal triggers), and — none free — a FIFO wait on the asked backend
// bounded by queue_wait_sec (shortened here so «saturated» arrives in ms). `burst` asks one after another (a deterministic fill
// order); `together` fires all 24 at once (the concurrent admission race · review #45263).
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { RelayAdmission, type AdmitResult } from './admission';
import { loadRelayPolicy, parseHqRelayRef, relayBrainFor, type RelayPolicy } from './policy';

const ROOT = join(import.meta.dir, '../../..');
const live = loadRelayPolicy(join(ROOT, 'graphs/policies/llm/mix.yaml'));

/** One capsule's turn as server.ts admits it: asked backend first, then the rest of order · first grant wins. */
async function ask(adm: RelayAdmission, policy: RelayPolicy, capsule: string): Promise<{ backend: string | null; result: AdmitResult }> {
  const asked = parseHqRelayRef(relayBrainFor(policy, 'spot-capsule', false).model ?? '')!.backend;
  const order = [asked, ...policy.order.filter(id => id !== asked)];
  for (const id of order) {
    const r = await adm.admit(id, capsule, undefined, { queue: false });
    if (r.ok) return { backend: id, result: r };
  }
  const queued = await adm.admit(asked, capsule);
  return { backend: queued.ok ? asked : null, result: queued };
}

/** the live policy with only the queue wait shortened (a held slot is never released in these scenes → the queue ends «saturated») */
const fast = (p: RelayPolicy): RelayPolicy => ({ ...p, queueWaitSec: 0.05 });

async function together(policy: RelayPolicy, n: number, payerFactor: (payer: string) => number | null) {
  const adm = new RelayAdmission(policy, { payerFactor });
  const results = await Promise.all(Array.from({ length: n }, (_, i) => ask(adm, policy, `cap-${i}`)));
  const got = results.map(r => r.backend);
  const by = (id: string) => got.filter(b => b === id).length;
  return { got, by, results, saturated: results.filter(r => !r.result.ok && r.result.refusal === 'saturated').length, snap: adm.snapshot() };
}

async function burst(policy: RelayPolicy, n: number, payerFactor: (payer: string) => number | null) {
  const adm = new RelayAdmission(policy, { payerFactor });
  const got: (string | null)[] = [];
  for (let i = 0; i < n; i++) got.push((await ask(adm, policy, `cap-${i}`)).backend);
  const by = (id: string) => got.filter(b => b === id).length;
  return { got, by, saturated: got.filter(b => b === null).length, snap: adm.snapshot() };
}

describe('HQ-RELAY-SESSIONS-AGY-FIRST · live mix.yaml', () => {
  test('C1 policy values: order agy → codex → claude → grok · agy 20 · codex 3 · claude 2', () => {
    expect(live.errors).toEqual([]);
    const p = live.policy;
    expect(p.order).toEqual(['agy', 'codex', 'claude', 'grok']);
    expect(p.backends.agy!.maxSessions).toBe(20);
    expect(p.backends.codex!.maxSessions).toBe(3);
    expect(p.backends.claude!.maxSessions).toBe(2);
    expect(p.backends.agy!.maxSessions + p.backends.codex!.maxSessions + p.backends.claude!.maxSessions).toBe(25);
  });

  test('E2 BRAIN-DOOR: a remote body now asks hq:agy first', () => {
    expect(relayBrainFor(live.policy, 'spot-capsule', false).model).toBe('hq:agy');
  });

  test('C2 sequential fill (deterministic order) · 24 capsules · grok payer at its cap → 25 seats · saturated 0 ≤ 1/24 · agy fills first · claude ≤ 2', async () => {
    // grok's payer at cap (the 12-11 fact «grok(결제자 한도)»): the spot share is agy + codex + claude = 25
    const r = await burst(fast(live.policy), 24, payer => (payer === 'grok' ? 0 : null));
    expect(r.saturated / 24).toBeLessThanOrEqual(1 / 24);
    expect(r.saturated).toBe(0);
    // agy fills first: the first twenty capsules are all agy, codex only after agy is full, claude only after codex is full
    expect(r.got.slice(0, 20)).toEqual(Array(20).fill('agy'));
    expect(r.got.slice(20, 23)).toEqual(Array(3).fill('codex'));
    expect(r.by('claude')).toBeLessThanOrEqual(2);
    expect(r.snap.find(s => s.backend === 'claude')!.running).toBeLessThanOrEqual(2);
    expect(r.by('agy') + r.by('codex') + r.by('claude')).toBe(24);
  });

  test('C2 concurrent: 24 capsules fire at once · grok at cap → saturated ≤ 1/24 · agy 20 · codex 3 · claude ≤ 2 · running never past max', async () => {
    const r = await together(fast(live.policy), 24, payer => (payer === 'grok' ? 0 : null));
    expect(r.saturated / 24).toBeLessThanOrEqual(1 / 24);
    expect(r.by('agy')).toBe(20);
    expect(r.by('codex')).toBe(3);
    expect(r.by('grok')).toBe(0);
    for (const s of r.snap) expect(s.running).toBeLessThanOrEqual(s.max);
    expect(r.snap.find(s => s.backend === 'claude')!.running).toBeLessThanOrEqual(2);
  });

  test('C3 past the ceiling: 26 capsules at once · grok at cap → exactly 1 saturated (the 26th) · nothing past max', async () => {
    const r = await together(fast(live.policy), 26, payer => (payer === 'grok' ? 0 : null));
    expect(r.saturated).toBe(1);
    expect([r.by('agy'), r.by('codex'), r.by('claude'), r.by('grok')]).toEqual([20, 3, 2, 0]);
    for (const s of r.snap) expect(s.running).toBeLessThanOrEqual(s.max);
  });

  test('every payer open → 26 capsules all seated (grok takes the 26th) · claude still ≤ 2', async () => {
    const r = await burst(fast(live.policy), 26, () => null);
    expect(r.saturated).toBe(0);
    expect(r.by('claude')).toBe(2);
    expect(r.by('grok')).toBe(1);
  });

  test('E1 pace gate kept: agy payer at its cap → agy refused, spill to codex/claude · nothing burns agy', async () => {
    const r = await burst(fast(live.policy), 24, payer => (payer === 'agy' || payer === 'grok' ? 0 : null));
    expect(r.by('agy')).toBe(0);
    expect(r.by('codex')).toBe(3);
    expect(r.by('claude')).toBe(2);
    expect(r.saturated).toBe(19);
  });
});
