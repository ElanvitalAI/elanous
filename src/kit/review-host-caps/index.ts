// kit/review-host-caps — the guardian's action behind the KPI review_slot_wait_p50 (GUARDIAN-KPI-ACT · 12-03).
// S: the guardian pane read «review_slot_wait_p50 18 (목표 ≤ 2) 위반» every pulse and did nothing — the KPI was declared
//    (graphs/loop-agents/guardian/agent.yaml kpis:) but no sub detector read it, so no action was ever planned.
// C: per-host budgets in RES POOL-CAPS.json can constrain pregate capacity.
// Q: within which bounds may the guardian raise them by itself, and on which hosts first?
// A: pure plan below — wait over target → +step on the idlest routable hosts (load1/ncpu ascending, idle first), each host never
//    past min(max_cap, ⌊ncpu ÷ cores_per_slot⌋, ⌊ramGiB ÷ ram_gib_per_slot⌋) · busy / unmeasured / unknown-size hosts never.
//    The guardian's lease sub runs it as rows (`review-host` · `review-rebalance`) through the shared resource-check kind:
//    act `review-cap-raise` (live port = POOL-CAPS write) · one status card per window (bus).
// 세 얼굴: 관측 = rows facts (cap · bound · load/ncpu) ⊕ the lease KPI line / 판단 근거 = graphs/policies/review-host-caps.yaml ⊕
//          guardian policies (target · cooldown · status window) / 수복과 인계 = the raise act (case ladder) · stuck (no host
//          below its bound) stays an open case that escalates on the ladder's SLA.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { withOpsValues } from '../ops-values/reader.js';
import { parseStageSlotsPolicy } from '../stage-slots/index.js';

export interface ReviewHostCapsPolicy {
  readonly poolCapsFile: string;
  readonly routePurpose: string;
  readonly minCap: number;
  readonly maxCap: number;
  readonly coresPerSlot: number;
  readonly ramGiBPerSlot: number;
  readonly step: number;
  readonly hostsPerTickMax: number;
  readonly idleLoadPerCpuMax: number;
  readonly busyLoadPerCpuMin: number;
}

export const REVIEW_HOST_CAPS_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/review-host-caps.yaml');
export const OFFICIAL_REVIEW_GATE_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/stage-slots.yaml');

/** Official review gate cap range (stages.review.floor..ceiling in graphs/policies/stage-slots.yaml · matches pregate.py 1–8). */
export function loadOfficialReviewCapRange(file = OFFICIAL_REVIEW_GATE_POLICY_FILE): { readonly min: number; readonly max: number } {
  const review = parseStageSlotsPolicy(parse(readFileSync(file, 'utf8'))).stages.review;
  if (!review || !Number.isFinite(review.ceiling)) throw new Error('review-host-caps: stage-slots.yaml stages.review.ceiling is required');
  return { min: review.floor, max: review.ceiling };
}

const num = (v: unknown, at: string, min = 0): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`review-host-caps: ${at} must be a number ≥ ${min}`);
  return v;
};
const str = (v: unknown, at: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`review-host-caps: ${at} is required`); return v; };

/** Parse the policy document (graphs/policies/review-host-caps.yaml). Clamps bounds to `gateRange` when given. */
export function parseReviewHostCapsPolicy(doc: unknown, gateRange?: { readonly min: number; readonly max: number }): ReviewHostCapsPolicy {
  const d = (doc ?? {}) as Record<string, unknown>; const b = (d.bounds ?? {}) as Record<string, unknown>;
  const rawMin = num(b.min_cap, 'bounds.min_cap', 1);
  const rawMax = num(b.max_cap, 'bounds.max_cap', 1);
  const p: ReviewHostCapsPolicy = {
    poolCapsFile: str(d.pool_caps_file, 'pool_caps_file'),
    routePurpose: str(d.route_purpose, 'route_purpose'),
    minCap: gateRange ? Math.max(rawMin, gateRange.min) : rawMin,
    maxCap: gateRange ? Math.min(rawMax, gateRange.max) : rawMax,
    coresPerSlot: num(b.cores_per_slot, 'bounds.cores_per_slot', 1), ramGiBPerSlot: num(b.ram_gib_per_slot, 'bounds.ram_gib_per_slot', 1),
    step: num(d.step, 'step', 1), hostsPerTickMax: num(d.hosts_per_tick_max, 'hosts_per_tick_max', 1),
    idleLoadPerCpuMax: num(d.idle_load_per_cpu_max, 'idle_load_per_cpu_max'), busyLoadPerCpuMin: num(d.busy_load_per_cpu_min, 'busy_load_per_cpu_min'),
  };
  if (p.minCap > p.maxCap) throw new Error('review-host-caps: bounds.min_cap > bounds.max_cap');
  if (p.idleLoadPerCpuMax > p.busyLoadPerCpuMin) throw new Error('review-host-caps: idle_load_per_cpu_max > busy_load_per_cpu_min');
  return p;
}

export function loadReviewHostCapsPolicy(file = REVIEW_HOST_CAPS_POLICY_FILE, gateFile = OFFICIAL_REVIEW_GATE_POLICY_FILE): ReviewHostCapsPolicy {
  return parseReviewHostCapsPolicy(withOpsValues('review-host-caps.yaml', parse(readFileSync(file, 'utf8'))), loadOfficialReviewCapRange(gateFile));   // CAPACITY-OPS-VALUES overlay
}

/** Cores per heavy slot a new server starts with (bounds.new_server_cores_per_slot). */
export function newServerCoresPerSlot(file = REVIEW_HOST_CAPS_POLICY_FILE): number {
  const doc = withOpsValues('review-host-caps.yaml', parse(readFileSync(file, 'utf8'))) as { bounds?: Record<string, unknown> };
  return num(doc.bounds?.new_server_cores_per_slot, 'bounds.new_server_cores_per_slot', 1);
}

/** One routable host as the plan sees it (null = not measured / not known — never guessed). */
export interface ReviewHostIn {
  readonly preemptible?: boolean;
  readonly host: string;
  readonly ncpu: number | null;
  readonly ramGiB: number | null;
  readonly load1: number | null;
  /** the host's review cap in force (POOL-CAPS review_cap) */
  readonly cap: number | null;
}

/** The host's own ceiling: min(max_cap, ⌊ncpu ÷ cores_per_slot⌋, ⌊ramGiB ÷ ram_gib_per_slot⌋) · null = cores or RAM unknown. */
export function reviewHostBound(h: Pick<ReviewHostIn, 'ncpu' | 'ramGiB'>, p: ReviewHostCapsPolicy): number | null {
  if (!h.ncpu || h.ncpu <= 0 || !h.ramGiB || h.ramGiB <= 0) return null;
  return Math.max(p.minCap, Math.min(p.maxCap, Math.floor(h.ncpu / p.coresPerSlot), Math.floor(h.ramGiB / p.ramGiBPerSlot)));
}

export type ReviewHostStatus = 'raise' | 'spare' | 'at-bound' | 'busy' | 'unknown' | 'ok';
export interface ReviewHostRow {
  readonly host: string; readonly status: ReviewHostStatus;
  readonly cap: number | null; readonly to: number | null; readonly bound: number | null; readonly loadPerCpu: number | null; readonly idle: boolean;
  readonly why: string;
}
export interface ReviewHostPlan {
  /** wait p50 over its target */
  readonly violated: boolean;
  readonly waitP50: number | null; readonly target: number;
  readonly rows: readonly ReviewHostRow[];
  /** the planned raises in pick order */
  readonly raises: ReadonlyArray<{ readonly host: string; readonly from: number; readonly to: number }>;
  /** violated but no host may take more (every routable host busy / at its bound / unknown) */
  readonly stuck: boolean;
}

const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Pure: which hosts get +step this pulse. Hosts keep their input order (= hosts.<route_purpose>) as the last tie-break. */
export function planReviewHostCaps(input: { waitP50: number | null; target: number; hosts: readonly ReviewHostIn[]; policy: ReviewHostCapsPolicy }): ReviewHostPlan {
  const { policy: p } = input;
  const violated = input.waitP50 !== null && input.waitP50 > input.target;
  const judged = input.hosts.map((h, i) => {
    const bound = reviewHostBound(h, p);
    const loadPerCpu = h.load1 !== null && h.ncpu ? r2(h.load1 / h.ncpu) : null;
    const idle = loadPerCpu !== null && loadPerCpu <= p.idleLoadPerCpuMax;
    const status: ReviewHostStatus = h.cap === null || bound === null || loadPerCpu === null ? 'unknown'
      : loadPerCpu >= p.busyLoadPerCpuMin ? 'busy' : h.cap >= bound ? 'at-bound' : 'spare';
    const why = status === 'unknown' ? `${h.cap === null ? 'cap' : bound === null ? 'cores/RAM' : 'load'} 모름`
      : `cap ${h.cap} · 상한 ${bound} · load/ncpu ${loadPerCpu!.toFixed(2)}${status === 'busy' ? ' (바쁨)' : idle ? ' (한가)' : ''}`;
    return { i, h, bound, loadPerCpu, idle, status, why };
  });
  const picks = violated
    ? judged.filter(j => j.status === 'spare').sort((a, b) => Number(b.idle) - Number(a.idle) || a.loadPerCpu! - b.loadPerCpu! || a.i - b.i).slice(0, p.hostsPerTickMax)
    : [];
  const picked = new Map(picks.map(j => [j.h.host, Math.min(j.bound!, j.h.cap! + p.step)]));
  const rows: ReviewHostRow[] = judged.map(j => {
    const to = picked.get(j.h.host) ?? null;
    return { host: j.h.host, status: to !== null ? 'raise' : violated ? j.status : 'ok', cap: j.h.cap, to, bound: j.bound, loadPerCpu: j.loadPerCpu, idle: j.idle,
      why: to !== null ? `${j.why} → ${to}` : j.why };
  });
  return { violated, waitP50: input.waitP50, target: input.target, rows, raises: picks.map(j => ({ host: j.h.host, from: j.h.cap!, to: picked.get(j.h.host)! })), stuck: violated && picks.length === 0 };
}

/** POOL-CAPS.json `review_cap` (host → cap) · null = unreadable. */
export function reviewCapsOf(doc: unknown): Record<string, number> | null {
  const rc = (doc as { review_cap?: unknown } | null)?.review_cap;
  if (!rc || typeof rc !== 'object' || Array.isArray(rc)) return null;
  return Object.fromEntries(Object.entries(rc as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isInteger(e[1]) && e[1] >= 0));
}

/** One status line for the bus (the raises that went through · the wait that caused them). */
export function rebalanceStatusLine(o: { waitP50: number | null; target: number; done: readonly string[] }): string {
  return `[수호자 · 리뷰 슬롯 재배분] 리뷰 대기 p50 ${o.waitP50 ?? '?'} (목표 ≤ ${o.target}) → 호스트별 리뷰 상한 올림 ${o.done.join(' · ')} — 한가한 호스트 먼저 · 코어·RAM 상한 안 · eln loop guardian status`;
}
