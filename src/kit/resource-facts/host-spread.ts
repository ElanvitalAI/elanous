/**
 * PREGATE-HOST-SPREAD — load, capacity, and in-flight aware host spread for pregate / tsc / full-gate routing.
 *
 * Addresses concurrent burst pileups (e.g. 7/7 pregates routed to one review/hand-first host before 1-min OS load1
 * updates, causing 905s changed-tsc timeouts):
 * 1) Accounts for active slot leases + recent burst dispatches (`inflight * job_cpu_weight / ncpu` and `inflight / capacity`).
 * 2) Applies a soft penalty to review/hand-first hosts (roles with `review` + `hand` and without `test`) on heavy gate
 *    purposes so dedicated gate/test hosts take priority while overflow still works.
 * 3) Spills cleanly onto approved cloud VMs (`paidApproved: true`) once local hosts reach `local_headroom_max` instead
 *    of saturating local hosts past 1.0 load/core.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { opsValuesSig, withOpsValuesText } from '../ops-values/reader.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { HostRole } from './types.js';

export interface SpreadPolicy {
  readonly jobCpuWeight: number;
  readonly localHeadroomMax: number;
  readonly hardLoadMax: number;
  readonly reviewHandGatePenalty: number;
  readonly dispatchWindowSec: number;
  readonly coresPerSlot: number;
  readonly minDiskFreeMb: number;
  /** A disk reading of GUARDIAN this young is used as it is; an older one is measured again over ssh. */
  readonly diskFactMaxAgeMin: number;
}

export const hostSpreadPolicyPath = (root = resolve(import.meta.dir, '../../..')): string =>
  join(root, 'graphs', 'policies', 'pregate-host-spread.yaml');

export function parseHostSpreadPolicy(text: string): SpreadPolicy {
  const doc = parse(text) as { spread?: Record<string, unknown> } | null;
  const s = doc?.spread;
  const num = (key: string, min: number): number => {
    const v = s?.[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) {
      throw new Error(`pregate-host-spread policy: invalid spread.${key}`);
    }
    return v;
  };
  return {
    jobCpuWeight: num('job_cpu_weight', 0),
    localHeadroomMax: num('local_headroom_max', 0.1),
    hardLoadMax: num('hard_load_max', 0.1),
    reviewHandGatePenalty: num('review_hand_gate_penalty', 0),
    dispatchWindowSec: num('dispatch_window_sec', 0),
    coresPerSlot: num('cores_per_slot', 1),
    minDiskFreeMb: num('min_disk_free_mb', 0),
    diskFactMaxAgeMin: num('disk_fact_max_age_min', 0),
  };
}

let policyMemo: { path: string; mtimeMs: number; ops: string; policy: SpreadPolicy } | null = null;

export function liveHostSpreadPolicy(path = hostSpreadPolicyPath()): SpreadPolicy {
  try {
    const mtimeMs = statSync(path).mtimeMs; const ops = opsValuesSig();
    if (policyMemo && policyMemo.path === path && policyMemo.mtimeMs === mtimeMs && policyMemo.ops === ops) return policyMemo.policy;
    // CAPACITY-OPS-VALUES: spread.cores_per_slot · local_headroom_max · hard_load_max carry the ledger overlay
    const policy = parseHostSpreadPolicy(withOpsValuesText('pregate-host-spread.yaml', readFileSync(path, 'utf8')));
    policyMemo = { path, mtimeMs, ops, policy };
    return policy;
  } catch {
    // Fallback only if the policy YAML is unreadable in an isolated bundle.
    return {
      jobCpuWeight: 2, // 출처: #41518 — matches graphs/policies/pregate-host-spread.yaml.
      localHeadroomMax: 0.75, // 출처: #41518 — matches guardian scale_headroom.
      hardLoadMax: 1, // 출처: #41518 — saturation ceiling.
      reviewHandGatePenalty: 0.35, // 출처: #41518 — review/hand-first soft gate penalty.
      dispatchWindowSec: 120, // 출처: #41518 — burst dedup window.
      // 출처: #42844 — same floor as hand_wt_age.hold in macrophage-hygiene.yaml.
      minDiskFreeMb: 20480,
      diskFactMaxAgeMin: 0, // 출처: HQ-TICKS-FIT-THEIR-TIME — without the policy every disk is measured.
      coresPerSlot: 4, // 출처: #41518 — default cores per gate slot.
    };
  }
}

export interface HostSpreadCandidate {
  readonly host: string;
  readonly roles: readonly HostRole[];
  readonly paid: boolean;
  readonly hq: boolean;
  readonly reachable: boolean;
  readonly reserved: boolean;
  readonly load1: number | null;
  readonly ncpu: number | null;
  readonly inflight: number;
  readonly capacity: number | null;
  readonly priority: number;
}

export interface RankedSpreadHost {
  readonly host: string;
  readonly ratio: number;
  readonly rawRatio: number;
  readonly inflight: number;
  readonly capacity: number;
  readonly tier: number;
  readonly reviewHandFirst: boolean;
  readonly saturated: boolean;
}

export interface SpreadPickResult {
  readonly host: string | null;
  readonly why: string;
  readonly ranked: readonly RankedSpreadHost[];
}

const heavyGatePurposes = new Set(['pregate', 'full-gate', 'tsc']);

/** Pure role-based detection: hosts dedicated primarily to review + hand work without the `test` compute role. */
export function isReviewHandPriorityHost(roles: readonly HostRole[]): boolean {
  return roles.includes('review') && roles.includes('hand') && !roles.includes('test');
}

/**
 * Pure capacity + load + in-flight host selector:
 * - Local hosts with headroom (`effectiveScore < localHeadroomMax` and not at capacity) take tier 0.
 * - Approved paid cloud VMs with headroom take tier 1 (so local wins while idle, but burst pressure spills cleanly
 *   onto cloud VMs before local hosts saturate or time out).
 * - Elevated-load local hosts (`< hardLoadMax`) take tier 2; saturated/at-capacity hosts take tier 3.
 * - Within each tier, lowest effective score (`max(effectiveLoad/ncpu, inflight/capacity) + reviewHandPenalty`) wins,
 *   then lowest inflight count, then priority, then candidate order.
 */
export function pickHostWithSpread(
  candidates: readonly HostSpreadCandidate[],
  purpose: string,
  policy: SpreadPolicy = liveHostSpreadPolicy(),
): SpreadPickResult {
  const usable = candidates.filter(c => c.reachable && !c.reserved && !c.hq && c.load1 !== null && c.ncpu !== null && c.ncpu > 0);
  const isHeavyGate = heavyGatePurposes.has(purpose);

  const scored = usable.map((c, idx) => {
    const ncpu = c.ncpu!;
    const load1 = c.load1!;
    const inflight = Math.max(0, c.inflight);
    const capacity = c.capacity !== null && c.capacity > 0
      ? c.capacity
      : Math.max(1, Math.floor(ncpu / policy.coresPerSlot));
    const atCapacity = inflight >= capacity;
    const rawRatio = load1 / ncpu;
    const loadWithInflight = (load1 + inflight * policy.jobCpuWeight) / ncpu;
    const capRatio = inflight / capacity;
    const baseScore = Math.max(loadWithInflight, capRatio);
    const reviewHandFirst = isHeavyGate && isReviewHandPriorityHost(c.roles);
    const effectiveScore = baseScore + (reviewHandFirst ? policy.reviewHandGatePenalty : 0);
    const saturated = atCapacity || effectiveScore >= policy.hardLoadMax;

    let tier: number;
    if (saturated) tier = 3;
    else if (!c.paid && effectiveScore < policy.localHeadroomMax) tier = 0;
    else if (c.paid) tier = 1;
    else tier = 2;

    return { c, idx, rawRatio, effectiveScore, inflight, capacity, tier, reviewHandFirst, saturated };
  }).sort((a, b) =>
    a.tier - b.tier
    || a.effectiveScore - b.effectiveScore
    || a.inflight - b.inflight
    || a.c.priority - b.c.priority
    || a.idx - b.idx,
  );

  const best = scored[0];
  const skipped = candidates
    .filter(c => !usable.includes(c))
    .map(c => `${c.host}:${!c.reachable ? 'unreachable' : c.reserved ? 'reserved' : c.hq ? 'hq' : 'unmeasured'}`);

  const ranked: RankedSpreadHost[] = scored.map(x => ({
    host: x.c.host,
    ratio: Math.round(x.effectiveScore * 100) / 100,
    rawRatio: Math.round(x.rawRatio * 100) / 100,
    inflight: x.inflight,
    capacity: x.capacity,
    tier: x.tier,
    reviewHandFirst: x.reviewHandFirst,
    saturated: x.saturated,
  }));

  const why = best
    ? `${best.c.host} load ${best.c.load1!.toFixed(1)}/${best.c.ncpu} · inflight ${best.inflight}/${best.capacity} · score ${best.effectiveScore.toFixed(2)} (tier ${best.tier}${best.reviewHandFirst ? ' · review/hand-first' : ''})${skipped.length ? ` · skipped ${skipped.join(' ')}` : ''}`
    : `no usable host (${skipped.join(' ') || 'none probed'})`;

  return { host: best?.c.host ?? null, why, ranked };
}

// ── Burst dispatch ledger + RES ledger capacity/inflight reader ────────────────────────────────────────────────────

export interface HostDispatchRow {
  readonly at: number;
  readonly host: string;
  readonly purpose: string;
  readonly pid?: number;
}

export const hostDispatchLedgerPath = (stateRoot = effectiveInstanceRoot()): string =>
  join(stateRoot, 'resource-facts', 'host-pick-dispatch.jsonl');

export function recordHostDispatch(host: string, purpose: string, opts: { stateRoot?: string; nowMs?: number } = {}): void {
  try {
    const p = hostDispatchLedgerPath(opts.stateRoot);
    mkdirSync(dirname(p), { recursive: true });
    const row: HostDispatchRow = { at: opts.nowMs ?? Date.now(), host, purpose, pid: process.pid };
    appendFileSync(p, `${JSON.stringify(row)}\n`);
  } catch { /* fail-soft: dispatch ledger must never break routing */ }
}

export function readRecentDispatchCounts(opts: { stateRoot?: string; windowSec?: number; nowMs?: number; purpose?: string } = {}): Record<string, number> {
  const counts: Record<string, number> = {};
  const windowMs = (opts.windowSec ?? liveHostSpreadPolicy().dispatchWindowSec) * 1000;
  if (windowMs <= 0) return counts;
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = nowMs - windowMs;
  try {
    const p = hostDispatchLedgerPath(opts.stateRoot);
    if (!existsSync(p)) return counts;
    const lines = readFileSync(p, 'utf8').split('\n').filter(Boolean).slice(-200);
    for (const line of lines) {
      try {
        const r = JSON.parse(line) as Partial<HostDispatchRow>;
        if (typeof r.at !== 'number' || r.at < cutoff || r.at > nowMs + 5_000 || typeof r.host !== 'string' || !r.host) continue;
        if (opts.purpose && r.purpose && r.purpose !== opts.purpose) continue;
        counts[r.host] = (counts[r.host] ?? 0) + 1;
      } catch { /* torn line */ }
    }
  } catch { /* unreadable */ }
  return counts;
}

/** Read live host slot capacities & active slot counts from RES resource-ledger + optional RES inflight locks + recent dispatches. */
export function liveHostSpreadState(opts: {
  stateRoot?: string;
  ledgerPath?: string;
  inflightDir?: string;
  purpose?: string;
  windowSec?: number;
  nowMs?: number;
} = {}): { capacities: Record<string, number>; inflight: Record<string, number>; leaseFull: Set<string> } {
  const capacities: Record<string, number> = {};
  const activeLeases: Record<string, number> = {};
  const leaseFull = new Set<string>();

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    const events = r.readResourceLedger(opts.ledgerPath ?? r.resourceLedgerPath());
    const hostsSeen = new Set<string>();
    for (const l of r.slotLeaseRecords(events)) {
      if (l.kind === 'host' && l.state === 'active') {
        activeLeases[l.host] = (activeLeases[l.host] ?? 0) + 1;
        hostsSeen.add(l.host);
      }
    }
    for (const e of events) {
      if (e.event === 'slot-capacity-policy' && e.policy.kind === 'host' && typeof e.policy.host === 'string') {
        hostsSeen.add(e.policy.host);
      }
    }
    for (const host of hostsSeen) {
      const cap = r.latestSlotCapacityPolicy(events, 'host', host)?.capacity;
      if (cap !== undefined && cap > 0) {
        capacities[host] = cap;
        if ((activeLeases[host] ?? 0) >= cap) leaseFull.add(host);
      }
    }
  } catch { /* no ledger */ }

  const lockCounts: Record<string, number> = {};
  if (opts.inflightDir && existsSync(opts.inflightDir)) {
    try {
      for (const name of readdirSync(opts.inflightDir)) {
        if (!name.endsWith('.lock')) continue;
        try {
          const raw = readFileSync(join(opts.inflightDir, name), 'utf8').trim();
          const fields: string[] = raw.split(/\s+/);
          const pid = Number(fields[0]);
          const host = fields[1];
          if (!Number.isInteger(pid) || pid <= 1 || !host || host === '-') continue;
          try { process.kill(pid, 0); } catch { continue; }
          lockCounts[host] = (lockCounts[host] ?? 0) + 1;
        } catch { /* skip unreadable lock */ }
      }
    } catch { /* ignore */ }
  }

  const recent = readRecentDispatchCounts({
    ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}),
    ...(opts.windowSec !== undefined ? { windowSec: opts.windowSec } : {}),
    ...(opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
    ...(opts.purpose ? { purpose: opts.purpose } : {}),
  });

  const inflight: Record<string, number> = {};
  const allHosts = new Set([...Object.keys(activeLeases), ...Object.keys(lockCounts), ...Object.keys(recent)]);
  for (const h of allHosts) {
    // Active leases/locks represent running jobs; recent dispatches cover the window before a job acquires its remote lock.
    inflight[h] = Math.max(activeLeases[h] ?? 0, lockCounts[h] ?? 0, recent[h] ?? 0);
  }
  return { capacities, inflight, leaseFull };
}
