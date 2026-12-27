// HQ-RELAY-SESSIONS-AGY-FIRST — live policy under a twelve-capsule burst.
// 🔗 내부 문서 `WORKER-UNIFY` §20 · contract docs/goals/HQ-RELAY-SESSIONS-AGY-FIRST.contract.yaml
//
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { RelayAdmission, type AdmitResult } from './admission';
import { loadRelayPolicy, parseHqRelayRef, relayBrainFor, type RelayPolicy } from './policy';

const ROOT = join(import.meta.dir, '../../..');
const live = loadRelayPolicy(join(ROOT, 'graphs/policies/llm/mix.yaml'));

/** One capsule's turn as server.ts admits it: the asked backend first, then the ones the brain door names (here: policy order). */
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

describe('HQ relay live policy', () => {
  test('C1: order and session limits', () => {
    expect(live.errors).toEqual([]);
    expect(live.policy.order).toEqual(['agy', 'codex', 'grok']); // claude: only for work that names it
    expect(['agy', 'codex', 'claude', 'grok'].map(id => live.policy.backends[id]!.maxSessions)).toEqual([6, 3, 2, 1]);
  });

  test('E2: remote body pins agy first', () => {
    expect(relayBrainFor(live.policy, 'spot-capsule', false).model).toBe('hq:agy');
  });

  test('C2: twelve concurrent capsules fill agy first with the rest is refused, not handed to claude', async () => {
    const r = await together(fast(live.policy), 12, payer => payer === 'grok' ? 0 : null);
    expect(r.got).toEqual([...Array(6).fill('agy'), ...Array(3).fill('codex'), null, null, null]);
    expect(r.saturated).toBe(3);
    expect(r.snap.find(s => s.backend === 'claude')!.running).toBe(0);
    for (const s of r.snap) expect(s.running).toBeLessThanOrEqual(s.max);
  });

  test('E1: capped agy is refused and spills to codex, never to claude', async () => {
    const factor = (payer: string) => payer === 'agy' || payer === 'grok' ? 0 : null;
    const admission = new RelayAdmission(fast(live.policy), { payerFactor: factor });
    expect(await admission.admit('agy', 'probe', undefined, { queue: false })).toMatchObject({ ok: false, refusal: 'payer-at-cap' });
    expect(relayBrainFor(live.policy, 'spot-capsule', false, factor).model).toBe('hq:codex');
    const r = await burst(fast(live.policy), 6, factor);
    expect(r.got).toEqual(['codex', 'codex', 'codex', null, null, null]);
  });
});
