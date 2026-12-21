// SCENE HOST-SOURCE-ONE-LEDGER ⊕ GUARDIAN-SCALE-CANDIDATES-LEDGER-1209 — the 12-09 22:58 KST ledger shape (scene names vm* · LLM 0):
//   H1 host@1 rows: an owned host · an on-demand VM · a spot worker · a pod read as the same row shape (provider · lifecycle · cost)
//   H2 lease candidates come from ledger rows only: a code seed (the RES catalog / resource-facts default) · a retired / sold host ·
//      a serving VM · an unhealthy VM · a spot worker · an unpriced VM never become candidates — a stopped priced ledger VM does
//   H3 the door filters by provider / lifecycle / role · an adapter swap changes no reader (the storage stays behind the door)
import { afterEach, expect, test } from 'bun:test';
import { filterHosts, hostGet, hostList, hostRowOf, leaseCandidatesFor, setHostSourceAdapter, type FactLike, type HostRow } from './index.js';

afterEach(() => setHostSourceAdapter(null));
const fact = (host: string, o: Partial<FactLike> = {}): FactLike => ({ host, roles: ['gate', 'test'], paid: true, paidApproved: false, hq: false, health: 'healthy', source: 'ledger', state: 'active', tags: [], ...o });

const LEDGER: HostRow[] = [
  hostRowOf(fact('vm-owned', { paid: false, tags: ['billing:owned', 'cloud:local'] }), null),
  hostRowOf(fact('vm-stopped', { tags: ['cloud:azure', 'region:koreacentral'], guardian: { instanceId: 'i-123' } }), 0.67),
  hostRowOf(fact('vm-serving', { paidApproved: true, tags: ['cloud:aws'] }), 1.28),
  hostRowOf(fact('vm-down', { health: 'unhealthy', registryHealth: 'down', tags: ['cloud:aws'] }), 1.28),
  hostRowOf(fact('vm-spot', { preemptible: true, paidApproved: true, tags: ['cloud:aws'] }), 0.14),
  hostRowOf(fact('vm-pod', { tags: ['billing:pod', 'cloud:runpod'] }), 0.4),
  hostRowOf(fact('vm-seed', { source: 'default', health: 'unknown' }), 0.67),           // resource-facts code seed (aws3 / gcp2 shape)
  hostRowOf(fact('vm-sold', { paid: false, state: 'retired', health: 'unhealthy' }), 0), // retired (mbp shape) — still in the RES catalog list
  hostRowOf(fact('vm-unpriced', { tags: ['cloud:oracle'] }), null),
  hostRowOf(fact('vm-review', { roles: ['review'] }), 1),
];

test('H1 host@1: owned · on-demand · spot · pod in one row shape — provider ⊕ lifecycle from row fields and tags, never the name', () => {
  const by = new Map(LEDGER.map((r) => [r.id, r]));
  expect([...by.values()].map((r) => `${r.id} ${r.provider} ${r.lifecycle}`).slice(0, 6)).toEqual([
    'vm-owned local owned', 'vm-stopped azure on-demand', 'vm-serving aws on-demand', 'vm-down aws on-demand', 'vm-spot aws spot', 'vm-pod runpod pod']);
  expect(by.get('vm-stopped')).toMatchObject({ v: 'host@1', region: 'koreacentral', providerRef: 'i-123', costPerHourUsd: 0.67, serving: false, source: 'ledger' });
  expect(by.get('vm-seed')!.provider).toBe('unknown'); // untagged → unknown (the guardian tags it) — the door never guesses from «aws3»
});

test('H2 lease candidates for the test lane: the stopped priced ledger VM only · every drop counted', () => {
  const r = leaseCandidatesFor(LEDGER, 'test');
  expect(r.candidates.map((h) => h.id)).toEqual(['vm-stopped']);
  expect(r.dropped).toEqual({ '이미 room': 1, '건강 아님': 1, '원장 미등록(시드)': 1, '요금 모름': 1 });
  expect(leaseCandidatesFor(LEDGER, 'test', new Set(['vm-stopped'])).candidates).toEqual([]); // a guardian hold wins
  expect(leaseCandidatesFor(LEDGER, 'review').candidates.map((h) => h.id)).toEqual(['vm-review']);
});

test('H3 the door: filters and an adapter swap — readers see the same host@1 rows', () => {
  setHostSourceAdapter({ rows: () => LEDGER });
  expect(hostList({ provider: 'aws' }).map((r) => r.id)).toEqual(['vm-down', 'vm-serving', 'vm-spot']);
  expect(hostList({ lifecycle: 'spot' }).map((r) => r.id)).toEqual(['vm-spot']);
  expect(hostList().some((r) => r.id === 'vm-sold')).toBe(false);          // retired rows only with all
  expect(hostList({ all: true }).some((r) => r.id === 'vm-sold')).toBe(true);
  expect(hostList({ ledgerOnly: true }).some((r) => r.id === 'vm-seed')).toBe(false);
  expect(hostGet('vm-pod')?.lifecycle).toBe('pod');
  expect(filterHosts(LEDGER, { role: 'review' })).toEqual([]);  // grant alone is insufficient
});
