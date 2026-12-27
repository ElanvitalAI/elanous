import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { hostsFor, resourceFacts } from '../kit/resource-facts/index.js';
import { capacityOrder, loadCapacityPolicy } from '../land-graph/land-check-hosts.js';
import { defaultRetryHosts, nextHost } from '../land-graph/red-receipt.js';

/** `land.graph.retryHosts` (tsc-timeout re-runs) · default = the registry's retry hosts (resource facts) · a configured host the
 *  registry rules out for tsc (unhealthy · reserved · off · HQ) is dropped · `first` moves to the front. */
export function retryHosts(cfg: { retryHosts?: unknown }, first?: string, facts = resourceFacts()): string[] {
  return defaultRetryHosts(facts, cfg.retryHosts, first);
}

/** REPAIR-THROUGHPUT ②: the hosts that run the repair lane's focused tests this tick — the route purpose's routable hosts (the HQ host
 *  never: kit/resource-facts eligibility) probed once (load ÷ ncpu) and kept while at or under the guardian's overload line
 *  (host_load_per_cpu_max — the line the desk and gate-remote read too; a host over it is routed away), least busy
 *  first. Empty → every repair that needs focused tests is transient this tick (never a local run). */
export function repairFocusedHosts(purpose: string, pick?: (purpose: import('../kit/resource-facts/index.js').RoutePurpose) => { ranked: ReadonlyArray<{ host: string; ratio: number }> }): string[] {
  try {
    const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
    if (!rf.isRoutePurpose(purpose)) return [];
    const { gp } = require('../guardian-agent/def.js') as typeof import('../guardian-agent/def.js');
    const overloadLine = gp('host_load_per_cpu_max');
    const knobs = rf.liveKnobLookup();
    return (pick ?? rf.pickHost)(purpose).ranked.filter(h => h.ratio <= rf.resolveKnob(knobs(h.host), rf.KNOB.loadLine, overloadLine).value).map(h => h.host);
  } catch { return []; }
}

/** LAND-TSC-ON-LANE: the first tsc host of one land = its lane (ratchet) host when the registry routes tsc there, else the
 *  registry's first tsc host (no lane · a lane host not routable for tsc). */
export function landTscFirstHost(rEnv: { LAND_RATCHET_HOST?: string }, tscHosts: readonly string[]): string | undefined {
  const lane = rEnv.LAND_RATCHET_HOST;
  return lane && tscHosts.includes(lane) ? lane : tscHosts[0];
}

/** LAND-CHECKS-REMOTE-BY-CAPACITY: the land's tsc hosts ordered by the guardian's capacity facts (src/land-graph/land-check-hosts.ts ·
 *  graphs/policies/land-checks-remote.yaml capacity) — the lane host stays first only when it has room. Fails open to the old order. */
export function landTscHostsByCapacity(cfg: { retryHosts?: unknown }, rEnv: { LAND_RATCHET_HOST?: string }, nowMs = Date.now()): string[] {
  const base = retryHosts(cfg, landTscFirstHost(rEnv, hostsFor('tsc')));
  try {
    const hosts = resourceFacts().hosts.map(h => ({ host: h.host, ncpu: h.ncpu, load1: h.load1 ?? null, loadAt: h.loadAt ?? null, memAvailGb: h.memAvailGb ?? null, health: h.health, hq: h.hq, guardian: h.guardian }));
    const ordered = capacityOrder(base, rEnv.LAND_RATCHET_HOST, hosts, loadCapacityPolicy(), nowMs);
    return ordered;
  } catch { return base; }
}

/**
 * STAGE-SLOTS-BY-PRESSURE: the n-th land of a tick runs its ratchet preflight on the n-th host of the guardian's lane order
 * (enqueue-ratchet-preflight.sh LAND_RATCHET_HOST) and falls back to the next distinct lane host (LAND_RATCHET_FALLBACK) when
 * the bundle copy fails · no lane host = the script's own default. Pure.
 */
export function ratchetEnv(hosts: readonly string[], n: number): { LAND_RATCHET_HOST?: string; LAND_RATCHET_FALLBACK?: string } {
  if (!hosts.length) return {};
  const host = hosts[n % hosts.length]!;
  const fallback = hosts.find((h) => h !== host);
  return { LAND_RATCHET_HOST: host, ...(fallback ? { LAND_RATCHET_FALLBACK: fallback } : {}) };
}

/**
 * PREGATE-RETRY host: the guardian's choice when present (guardian v2 #40352/#40362) — its fresh route
 * (`<state>/res/route.json` {host, at} ≤ 15 min) unless that is the host that timed out, else `eln res host pick --reserved <avoid>`
 * — then the configured rotation (`land.graph.retryHosts`). Every step fails open to the next.
 */
export function retryHost(avoid: string, hosts: readonly string[], o: { stateRoot?: string; nowMs?: number; pick?: (avoid: string) => string | null } = {}): string {
  const okHost = (h: unknown): h is string => typeof h === 'string' && /^[\w.-]{1,64}$/.test(h) && h !== avoid;
  // The ledger's eligible hosts are the only admission list. A route or guardian pick
  // may choose among them, but never reintroduce a retired or unregistered host.
  const eligible = new Set(hosts);
  if (eligible.size === 0) return '';
  try {
    const r = JSON.parse(readFileSync(join(o.stateRoot ?? effectiveInstanceRoot(), 'res', 'route.json'), 'utf8')) as { host?: unknown; at?: unknown };
    const age = typeof r.at === 'string' ? (o.nowMs ?? Date.now()) - Date.parse(r.at) : NaN;
    if (okHost(r.host) && eligible.has(r.host) && age >= 0 && age <= 15 * 60_000) return r.host; // a future-dated route (clock skew) is not fresh
  } catch { /* no route file — fall through inside the eligible set */ }
  const picked = (() => { try { return (o.pick ?? guardianPick)(avoid); } catch { return null; } })();
  if (okHost(picked) && eligible.has(picked)) return picked;
  return nextHost(avoid, hosts);
}
/** `eln res host pick --reserved <avoid>` through this same CLI (only when the command exists · 90 s: it probes hosts over ssh). */
function guardianPick(avoid: string): string | null {
  const bin = process.argv[1];
  if (!bin || !/elanous\.mjs$/.test(bin)) return null;
  const r = spawnSync(process.execPath, [bin, 'res', 'host', 'pick', '--reserved', avoid], { encoding: 'utf8', timeout: 90_000 });
  return r.status === 0 ? (r.stdout ?? '').trim().split('\n').pop() ?? null : null;
}
