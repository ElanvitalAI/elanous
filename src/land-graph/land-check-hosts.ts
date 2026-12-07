// LAND-CHECKS-REMOTE-BY-CAPACITY (0.4.5 P0) — which host runs a land-time check (tsc · isolation), by the guardian's capacity facts.
//
// S: land-time tsc hosts were tried in the ledger order of hosts.pregate (mbp first · 12-03 slow lands while gcp4 idled) and the
//    isolation gate ran on the HQ host itself (load 80–110 on gcp1).
// C: the guardian ledger already knows each host's cores and its last 1-min load (resource facts · host.<h> load1/loadAt).
// Q: how does a land pick the host with the most room, without a second ledger reader and without ever landing on HQ?
// A: one pure ranking over the resource facts (free cores = ncpu − load1 · load per core · fact age) whose numbers live in
//    graphs/policies/land-checks-remote.yaml `capacity:` · the land command's LAND_TSC_HOSTS and the remote check runner
//    (src/land-graph/land-checks-remote.ts) both read it. HQ hosts never appear; all-busy keeps the ledger order (never empty).
// 세 얼굴: 관측 = `LAND_CHECK_HOSTS ordered=… skipped=…` (stderr of the runner) · 판단 근거 = resource facts ⊕ the policy ·
//          수복과 인계 = a busy/unmeasured host is ranked last or skipped, never the reason a land stops (all-busy → ledger order).
import { capacityPolicyPath, loadCapacityPolicy, parseCapacityPolicy, rankHostsByCapacity, type CapacityFact, type CapacityPolicy, type CapacityRanking } from '../kit/resource-facts/capacity.js';

// HOST-CAPACITY-ORDER: the ranking moved to kit/resource-facts/capacity.ts (every heavy route reads it) — re-exported for the land lane.
export { loadCapacityPolicy, parseCapacityPolicy, rankHostsByCapacity, type CapacityFact, type CapacityPolicy, type CapacityRanking };
export const landChecksPolicyPath = (): string => capacityPolicyPath();

/** The land command's tsc host list: capacity order over `hosts` · the lane host stays first only when it is not busy. */
export function capacityOrder(hosts: readonly string[], lane: string | undefined, facts: readonly CapacityFact[], pol: CapacityPolicy, nowMs: number): string[] {
  const byHost = new Map(facts.map(f => [f.host, f]));
  const known = hosts.map(h => byHost.get(h) ?? { host: h });
  const { ordered } = rankHostsByCapacity(known, pol, nowMs);
  if (lane && ordered.includes(lane)) return [lane, ...ordered.filter(h => h !== lane)];
  return ordered;
}

export function formatRanking(r: CapacityRanking): string {
  return `LAND_CHECK_HOSTS ordered=${r.ordered.join(',') || '-'} skipped=${r.skipped.map(s => `${s.host}:${s.why.replace(/\s+/g, '_')}`).join(',') || '-'}`;
}

/** Live: the routable tsc hosts (resource facts · hostsFor('tsc')) ranked by capacity. */
export function liveCapacityRanking(nowMs = Date.now()): CapacityRanking {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
  const facts = rf.resourceFacts({ fresh: true });
  const routable = new Set(rf.hostsFor('tsc', { facts }));
  const candidates = facts.hosts.filter(h => routable.has(h.host)).map(h => ({ host: h.host, ncpu: h.ncpu, load1: h.load1 ?? null, loadAt: h.loadAt ?? null, memAvailGb: h.memAvailGb ?? null, health: h.health, hq: h.hq }));
  return rankHostsByCapacity(candidates, loadCapacityPolicy(), nowMs);
}
