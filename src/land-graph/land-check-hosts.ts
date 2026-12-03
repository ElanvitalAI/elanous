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
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface CapacityPolicy { readonly minFreeCores: number; readonly maxLoadPerCpu: number; readonly maxFactAgeMin: number }
export const landChecksPolicyPath = (repo = resolve(import.meta.dir, '../..')): string => join(repo, 'graphs', 'policies', 'land-checks-remote.yaml');

/** Strict: the `capacity:` block of graphs/policies/land-checks-remote.yaml (throws naming the bad key). */
export function parseCapacityPolicy(text: string): CapacityPolicy {
  const doc = parseYaml(text) as { capacity?: Record<string, unknown> } | null;
  const c = doc?.capacity;
  if (!c || typeof c !== 'object') throw new Error('land-checks-remote policy: capacity must be a mapping');
  const n = (k: string): number => {
    const v = c[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`land-checks-remote policy: capacity.${k} must be a non-negative number`);
    return v;
  };
  return { minFreeCores: n('min_free_cores'), maxLoadPerCpu: n('max_load_per_cpu'), maxFactAgeMin: n('max_fact_age_min') };
}
export function loadCapacityPolicy(path = landChecksPolicyPath()): CapacityPolicy { return parseCapacityPolicy(readFileSync(path, 'utf8')); }

export interface CapacityFact {
  readonly host: string; readonly ncpu?: number | null; readonly load1?: number | null; readonly loadAt?: string | null;
  readonly health?: string; readonly hq?: boolean;
}
export interface CapacityRanking { readonly ordered: string[]; readonly skipped: { host: string; why: string }[] }

/**
 * Pure. `facts` = the candidate hosts in ledger order. Skip HQ · unhealthy/reserved · measured-and-busy (free cores below the line
 * or load per core above it). Measured hosts first by free cores ↓, load per core ↑, name; unmeasured / stale facts after them in
 * ledger order. Nothing left → the non-HQ candidates in ledger order (a land never stops for want of a host ranking).
 */
export function rankHostsByCapacity(facts: readonly CapacityFact[], pol: CapacityPolicy, nowMs: number): CapacityRanking {
  const skipped: { host: string; why: string }[] = [];
  const measured: { host: string; free: number; lpc: number }[] = [];
  const unmeasured: string[] = [];
  const nonHq = facts.filter(f => !f.hq);
  for (const f of facts) {
    if (f.hq) { skipped.push({ host: f.host, why: 'hq' }); continue; }
    if (f.health && f.health !== 'healthy') { skipped.push({ host: f.host, why: f.health }); continue; }
    const at = f.loadAt ? Date.parse(f.loadAt) : NaN;
    const fresh = Number.isFinite(at) && (nowMs - at) / 60_000 <= pol.maxFactAgeMin;
    if (typeof f.load1 !== 'number' || typeof f.ncpu !== 'number' || f.ncpu <= 0 || !fresh) { unmeasured.push(f.host); continue; }
    const free = f.ncpu - f.load1; const lpc = f.load1 / f.ncpu;
    if (free < pol.minFreeCores) { skipped.push({ host: f.host, why: `free cores ${free.toFixed(1)} < ${pol.minFreeCores}` }); continue; }
    if (lpc > pol.maxLoadPerCpu) { skipped.push({ host: f.host, why: `load/cpu ${lpc.toFixed(2)} > ${pol.maxLoadPerCpu}` }); continue; }
    measured.push({ host: f.host, free, lpc });
  }
  measured.sort((a, b) => b.free - a.free || a.lpc - b.lpc || a.host.localeCompare(b.host));
  const ordered = [...measured.map(m => m.host), ...unmeasured];
  if (ordered.length === 0 && nonHq.length > 0) return { ordered: nonHq.map(f => f.host), skipped: [...skipped, { host: '*', why: 'all-busy: ledger order' }] };
  return { ordered, skipped };
}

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
  const facts = rf.resourceFacts();
  const routable = new Set(rf.hostsFor('tsc', { facts }));
  const candidates = facts.hosts.filter(h => routable.has(h.host)).map(h => ({ host: h.host, ncpu: h.ncpu, load1: h.load1 ?? null, loadAt: h.loadAt ?? null, health: h.health, hq: h.hq }));
  return rankHostsByCapacity(candidates, loadCapacityPolicy(), nowMs);
}
