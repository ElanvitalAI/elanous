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
  const known = hosts.map(h => byHost.get(h) ?? { host: h }).filter(f => !(typeof f.memAvailGb === 'number' && f.memAvailGb < (pol.minMemAvailGb ?? 0)));
  const ranking = rankHostsByCapacity(known, pol, nowMs);
  const { ordered } = withCpuBusyLast(ranking, known, pol);
  if (lane && ordered.includes(lane) && !ranking.skipped.some(s => s.host === lane)) return [lane, ...ordered.filter(h => h !== lane)];
  return ordered;
}

export function formatRanking(r: CapacityRanking): string {
  return `LAND_CHECK_HOSTS ordered=${r.ordered.join(',') || '-'} skipped=${r.skipped.map(s => `${s.host}:${s.why.replace(/\s+/g, '_')}`).join(',') || '-'}`;
}

/** The resource-facts boundary liveCapacityRanking reads (injectable so a scene drives the real function). */
export interface CapacitySource {
  resourceFacts(o: { fresh: boolean }): { hosts: readonly { host: string; ncpu?: number | null; load1?: number | null; loadAt?: string | null; memAvailGb?: number | null; health?: string; hq?: boolean; guardian?: Readonly<Record<string, unknown>> }[] };
  hostsFor(kind: 'tsc', o: { facts: unknown }): string[];
}
/** Live: the routable tsc hosts (resource facts · hostsFor('tsc')) ranked by capacity · CPU-busy hosts last (LAND-BUSY-HOST-LAST). */
export function liveCapacityRanking(nowMs = Date.now(), src?: CapacitySource, pol: CapacityPolicy = loadCapacityPolicy()): CapacityRanking {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rf = src ?? (require('../kit/resource-facts/index.js') as CapacitySource);
  const facts = rf.resourceFacts({ fresh: true });
  const routable = new Set(rf.hostsFor('tsc', { facts }));
  const candidates = facts.hosts.filter(h => routable.has(h.host)).map(h => ({ host: h.host, ncpu: h.ncpu, load1: h.load1 ?? null, loadAt: h.loadAt ?? null, memAvailGb: h.memAvailGb ?? null, health: h.health, hq: h.hq, guardian: h.guardian }));
  return withCpuBusyLast(rankHostsByCapacity(candidates, pol, nowMs), candidates, pol);
}

// LAND-BUSY-HOST-LAST (P0 · 12-13 16:2x KST): rankHostsByCapacity DROPS a CPU-busy host unless every host is busy, while this
//   policy (land-checks-remote.yaml capacity:) promises «a busy host is routed away (last), never dropped». 12-13: msb1 (32 cores ·
//   512 GB · 325 GB available · top 36–58 % idle) read load1 27–29 — macOS load counts disk-bound work (a 3 h `find -exec chmod`) —
//   so «free cores 3 < 4» dropped it from every land tsc pool; the pool fell to 16 GB spot workers (tsc cap 0) → pre-tsc
//   «no host with tsc memory» and the single-PR land «tsc-preflight reason=no-reachable-host» (#45932 refused twice).
//   A land check is RAM-bound (the per-host SLOT_PROBE ⊕ slots.mem_gb decide there), so a CPU-busy host rides last instead.
//   Decided on the facts (not on the skip text): HQ · health other than healthy · unmeasured · a RAM fact below
//   capacity.min_mem_avail_gb stay out, as before.
// 세 얼굴: 관측 = `LAND_CHECK_HOSTS ordered=… skipped=…` (busy hosts keep their skipped reason · `busy-last` marker) ·
//          판단 근거 = resource facts ⊕ capacity: ⊕ the slot probe · 수복과 인계 = busy host last → slot gate decides on RAM.
export function withCpuBusyLast(r: CapacityRanking, facts: readonly CapacityFact[], pol: CapacityPolicy): CapacityRanking {
  if (r.skipped.some(s => s.host === '*')) return r;   // all-busy fallback already lists them
  const minRam = pol.minMemAvailGb ?? 0;
  const busy = facts.filter(f => !f.hq && (!f.health || f.health === 'healthy') && !r.ordered.includes(f.host)
      && typeof f.load1 === 'number' && typeof f.ncpu === 'number' && f.ncpu > 0
      && !(minRam > 0 && typeof f.memAvailGb === 'number' && f.memAvailGb < minRam))
    .sort((a, b) => (a.load1 as number) / (a.ncpu as number) - (b.load1 as number) / (b.ncpu as number) || a.host.localeCompare(b.host))
    .map(f => f.host);
  return busy.length ? { ordered: [...r.ordered, ...busy], skipped: [...r.skipped, { host: busy.join('+'), why: 'busy-last' }] } : r;
}
