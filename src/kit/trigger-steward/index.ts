// TRIGGER-STEWARD-MULTILANE (0.4.18 P0 · 대표 12-17 09:4x «트리거를 멀티 감독자/매니저가 감독해야») — the pure half of the trigger steward elan.
// 세 얼굴: 관측 = 레지스트리 행 ⊕ 마지막 install pass 드리프트 묶음 ⊕ liaison-map 행위자 ⊕ (2차) 발사 원장 · 호스트 부하 → 레인(주인)별 KPI 5
//   ⊕ HQ 용량 근거 / 판단 근거 = graphs/policies/trigger-steward.yaml / 수복과 인계 = 처방 행(reregister · declaration-fix · cause-card ·
//   reassign-owner · capacity) — src/kit/trigger-steward/live.ts 가 prescriptions.jsonl 에 씀 · 발송 = 2b · 재배정 제안 표 = 3차.
// 2차(12-17): retry-wait = «용량 대기(run_concurrency deferred)» vs «실패 재시도» 분리 — 실측 68 중 67 이 용량 대기였다. 레인 KPI 는 실패 재시도만,
//   용량 대기는 HQ 용량 처방 한 통(정책 주인)으로. 드리프트는 지금 레지스트리로 해소를 확인하고, 묶음이 낡으면 «미측정».
// Pure: no fs, no clock — every input is an argument.
import { parse } from 'yaml';

export interface StewardPolicy {
  readonly notExecutor: readonly string[];
  readonly retryWaitRatioMax: number;
  readonly retryWaitSpike: number;
  readonly exceptionMax: number;
  readonly lagCadenceFactor: number;
  readonly conditionCadenceMin: number;
  readonly driftMax: number;
  readonly driftBatchMaxAgeH: number;
  readonly eventOnlyWhy: string;
  readonly topIds: number;
  readonly reopenAfterMin: number;
  readonly ledgerScanMaxMb: number;
  readonly repairMaxPerCycle?: number;
  readonly capacity: {
    readonly marker: string;
    readonly waitMin: number;
    readonly windowH: number;
    readonly policyPath: string;
    readonly policyKey: string;
    readonly ownerFallback: string;
    readonly reserveHoggerHours: number;
    readonly reserveLongRunSec: number;
    readonly offloadMeanSec: number;
    readonly offloadTop: number;
    readonly loadPerCpuHigh: number;
  };
  /** 3차: owner reassignment proposal groups (OP 12-17 확정 · liaison-map R&R 도메인 A 기준 — supervisor 필드 기계 매핑 아님). */
  readonly reassign: readonly ReassignRule[];
}

/** One proposal group: these triggers, while owned by `from`, belong to `to` (the A of `domain`). Applied only through the ledger door. */
export interface ReassignRule { readonly from: string; readonly to: string; readonly domain: string; readonly ids: readonly string[] }

/** The registry row fields the steward reads (src/loops/trigger-registry TriggerRow). */
export interface StewardTriggerRow {
  readonly graphId: string;
  readonly owner: string;
  readonly stage: 'shadow' | 'live' | 'retired';
  readonly lastStatus: string | null;
  readonly lastAt: string | null;
  readonly registeredAt: string;
  /** The trigger's own cadence in ms (trigger-registry triggerCadenceMs) · null = unknown (never aged). */
  readonly cadenceMs: number | null;
  /** The latest fire's error (read for retry-wait rows only) — tells capacity waits from failure retries. */
  readonly lastError?: string | null;
  readonly declSha?: string;
  /** The loop agent this trigger is the tick of — a reserve member without one is not a supervisor. */
  readonly loopAgent?: string | null;
  /** Admission classing inputs (trigger-launch classifyReserve): the reflex lane and the goal deadline (batch cut). */
  readonly lane?: 'reflex';
  readonly goalDeadlineMin?: number;
}

/** One row of the last install pass's drift batch (loop-logs trigger-declaration-drift). */
export interface DriftRow {
  readonly graphId: string;
  readonly file: string;
  readonly registrySha: string | null;
  readonly why: string;
  /** `loop.owner` of the declaration when readable — else null (lane «?»). */
  readonly owner: string | null;
  readonly at?: string;
}

export type DriftClass = 'stale-registered' | 'never-registered' | 'event-only';
export type WaitClass = 'failure' | 'capacity:hq_max' | 'capacity:start_rate' | 'capacity:reserve' | 'capacity:other';

export interface Lane {
  readonly owner: string;
  readonly registered: number;
  readonly live: number;
  readonly retired: number;
  /** Failure retries only (2차) — capacity waits are `capacityWait`. */
  readonly retryWait: readonly string[];
  readonly capacityWait: readonly string[];
  readonly retryWaitRatio: number | null;
  readonly retryWaitDelta: number | null;
  readonly exception: readonly string[];
  readonly staleSkipped: readonly string[];
  readonly lagging: readonly string[];
  readonly driftStale: readonly string[];
  readonly driftNever: readonly string[];
  readonly ownerGap: boolean;
  /** Which KPI rows breach (names) — empty = healthy lane. */
  readonly breaches: readonly string[];
}

export type PrescriptionKind = 'reregister' | 'declaration-fix' | 'cause-card' | 'reassign-owner' | 'capacity' | 'reassign-proposal';
export interface Prescription {
  readonly key: string;            // `${lane}|${kind}` — one open row per key per reopen window
  readonly lane: string;
  readonly kind: PrescriptionKind;
  readonly to: string;             // who acts (GUARDIAN · the lane owner · OP · the run_concurrency policy owner)
  readonly graphIds: readonly string[];
  readonly count: number;
  readonly why: string;
  /** Numbers the prescription stands on (capacity: reserve use · load per CPU · hoggers · offload candidates). */
  readonly evidence?: Readonly<Record<string, unknown>>;
}

/** HQ capacity facts (live.ts: launch ledger window · os load · reserve membership) — null pieces = unmeasured. */
export interface CapacityFacts {
  readonly owner: string;
  readonly windowH: number;
  readonly loadPerCpu: number | null;
  readonly reserve: { readonly slots: number; readonly mean: number; readonly p90: number; readonly fullPct: number } | null;
  readonly ordinarySlots: number | null;
  /** Per graph run-hours in the window. */
  /** memberWhy = why this graph holds a reserve seat: `derived` (the admission rule: a supervisor tick or its primary-KPI input) ·
   *  `listed` (trigger-registry.yaml reserve.graphs — declared with its reason there) · null = a member with no declared reason. */
  readonly graphs: readonly { readonly graphId: string; readonly owner: string; readonly member: boolean; readonly memberWhy: 'derived' | 'listed' | null; readonly runs: number; readonly hours: number; readonly meanSec: number }[];
}

export interface StewardCycle {
  readonly lanes: readonly Lane[];
  readonly totals: { readonly registered: number; readonly live: number; readonly retired: number; readonly retryWait: number; readonly capacityWait: number;
    readonly capacityByClass: Readonly<Record<string, number>>; readonly exception: number; readonly staleSkipped: number; readonly lagging: number;
    readonly driftStale: number; readonly driftNever: number; readonly driftResolved: number; readonly driftUnmeasuredH: number | null; readonly eventOnly: number;
    readonly ownerGapTriggers: number;
    /** 3차 재배정 제안: proposed = 아직 옛 주인인 트리거 · applied = 이미 새 주인 · invalid = 지도에 없는 받는 이 · gone = 레지스트리에 없는 id · retired = 등록부에 있으되 은퇴. */
    readonly reassign: { readonly proposed: number; readonly applied: number; readonly invalid: number; readonly gone: number; readonly retired: number } };
  /** KPI = lanes breaching any row (0 = every lane healthy). */
  readonly kpi: number;
  readonly prescriptions: readonly Prescription[];
}

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
const str = (v: unknown, d: string): string => (typeof v === 'string' && v ? v : d);

export function parseStewardPolicy(text: string): StewardPolicy {
  const d = (parse(text) ?? {}) as { schema?: unknown; lanes?: { not_executor?: unknown }; kpi?: Record<string, unknown>; prescriptions?: Record<string, unknown>; capacity?: Record<string, unknown>; reassign?: unknown };
  if (d.schema !== 1) throw new Error('trigger-steward policy: schema must be 1');
  const k = d.kpi ?? {}; const p = d.prescriptions ?? {}; const c = d.capacity ?? {};
  const ne = Array.isArray(d.lanes?.not_executor) ? d.lanes!.not_executor.filter((x): x is string => typeof x === 'string') : [];
  return {
    notExecutor: ne,
    retryWaitRatioMax: num(k.retry_wait_ratio_max, 0.25), retryWaitSpike: num(k.retry_wait_spike, 5), exceptionMax: num(k.exception_max, 0),
    lagCadenceFactor: num(k.lag_cadence_factor, 3), conditionCadenceMin: num(k.condition_cadence_min, 60), driftMax: num(k.drift_max, 0),
    driftBatchMaxAgeH: num(k.drift_batch_max_age_h, 6),
    eventOnlyWhy: str(k.event_only_why, 'needs exactly one of cron | condition'),
    topIds: num(p.top_ids, 8), reopenAfterMin: num(p.reopen_after_min, 360), ledgerScanMaxMb: num(p.ledger_scan_max_mb, 64),
    repairMaxPerCycle: Math.min(1, Math.max(0, Math.floor(num(p.repair_max_per_cycle, 0)))),
    capacity: {
      marker: str(c.marker, 'deferred: run_concurrency'), waitMin: num(c.wait_min, 10), windowH: num(c.window_h, 12),
      policyPath: str(c.policy_path, 'graphs/policies/trigger-registry.yaml'), policyKey: str(c.policy_key, 'run_concurrency'), ownerFallback: str(c.owner_fallback, 'GUARDIAN'),
      reserveHoggerHours: num(c.reserve_hogger_hours, 2), reserveLongRunSec: num(c.reserve_long_run_sec, 300), offloadMeanSec: num(c.offload_mean_sec, 600), offloadTop: num(c.offload_top, 5),
      loadPerCpuHigh: num(c.load_per_cpu_high, 1.5),
    },
    reassign: parseReassign(d.reassign),
  };
}

/** `reassign:` groups — a malformed group is dropped (never a half rule). Owners are upper-cased like the lanes. */
export function parseReassign(v: unknown): ReassignRule[] {
  if (!Array.isArray(v)) return [];
  const U = (x: unknown): string => (typeof x === 'string' ? x.trim().toUpperCase() : '');
  return v.flatMap((g): ReassignRule[] => {
    const r = (g ?? {}) as Record<string, unknown>;
    const ids = Array.isArray(r.ids) ? r.ids.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
    return U(r.from) && U(r.to) && U(r.from) !== U(r.to) && ids.length ? [{ from: U(r.from), to: U(r.to), domain: typeof r.domain === 'string' ? r.domain : '', ids }] : [];
  });
}

/**
 * 3차 재배정 제안 행 — one row per (from → to) group: the triggers still owned by `from`. The steward never changes an owner
 * (applying is the registry's ledger door · OP decides) — the row carries the whole id list in evidence. A `to` that is not a
 * liaison actor writes no row (counted invalid) · ids already owned by `to` are applied · ids the registry no longer has are gone.
 */
export function reassignProposals(rows: readonly StewardTriggerRow[], rules: readonly ReassignRule[], actors: ReadonlySet<string> | null, policy: StewardPolicy):
  { rows: Prescription[]; proposed: number; applied: number; invalid: number; gone: number; retired: number } {
  // r1 m1: retired 행은 «사라진 id» 가 아니다 — 등록부에 있으되 은퇴한 id(retired) 와 등록부에 없는 id(gone) 를 따로 센다.
  const byId = new Map(rows.filter(r => r.stage !== 'retired').map(r => [r.graphId, r.owner.trim().toUpperCase()]));
  const retiredIds = new Set(rows.filter(r => r.stage === 'retired').map(r => r.graphId));
  const out: Prescription[] = []; let proposed = 0, applied = 0, invalid = 0, gone = 0, retired = 0;
  for (const g of rules) {
    const present = g.ids.filter(id => byId.has(id));
    const ret = g.ids.filter(id => !byId.has(id) && retiredIds.has(id)).length;
    retired += ret;
    gone += g.ids.length - present.length - ret;
    applied += present.filter(id => byId.get(id) === g.to).length;
    const ids = present.filter(id => byId.get(id) === g.from).sort();
    if (!ids.length) continue;
    if (actors !== null && !actors.has(g.to)) { invalid += ids.length; continue; }
    proposed += ids.length;
    // r1 m2: 같은 (from → to) 쌍이 도메인별로 여러 그룹일 수 있다 — 키에 도메인(없으면 첫 id)을 넣어 그룹마다 고유하게.
    out.push({ key: reassignKey(g), lane: g.from, kind: 'reassign-proposal', to: 'OP', graphIds: ids.slice(0, policy.topIds), count: ids.length,
      why: `재배정 제안 ${g.from} → ${g.to}${g.domain ? `(${g.domain})` : ''} ${ids.length} — 적용은 레지스트리 원장 문(감독은 주인을 바꾸지 않는다)`,
      evidence: { from: g.from, proposedOwner: g.to, domain: g.domain, ids } });
  }
  return { rows: out, proposed, applied, invalid, gone, retired };
}

/** One ledger key per proposal group — `${from}|reassign-proposal:${to}#${domain || first id}` (r1 m2).
 *  No legacy key to read: `reassign-proposal` rows are new in this PR — main (1차 #47188 · 2차 #47227) never wrote one
 *  (git grep origin/main = 0) and the live prescriptions.jsonl held 0 such rows on 12-17 (18 rows · r1b must N/A). */
export const reassignKey = (g: ReassignRule): string => `${g.from}|reassign-proposal:${g.to}#${g.domain || [...g.ids].sort()[0]}`;

export function classifyDrift(row: DriftRow, policy: StewardPolicy): DriftClass {
  if (row.registrySha) return 'stale-registered';
  return row.why.includes(policy.eventOnlyWhy) ? 'event-only' : 'never-registered';
}

/** Capacity wait (the run_concurrency admission deferred the window) vs a failure retry. */
export function classifyWait(error: string | null | undefined, policy: StewardPolicy): WaitClass {
  const e = error ?? '';
  if (!e.includes(policy.capacity.marker)) return 'failure';
  if (e.includes('start_rate')) return 'capacity:start_rate';
  if (e.includes('supervisor_reserve')) return 'capacity:reserve';
  if (e.includes('hq_max')) return 'capacity:hq_max';
  return 'capacity:other';
}

/** Rows of the newest batch only (one install pass writes all its rows with the same `at`). */
export function lastDriftBatch<T extends { at?: unknown }>(rows: readonly T[]): T[] {
  let last = '';
  for (const r of rows) if (typeof r.at === 'string' && r.at > last) last = r.at;
  return last ? rows.filter(r => r.at === last) : [];
}

/**
 * A drift row the CURRENT registry already answers is resolved: a refused re-declaration whose registry row has since changed sha
 * (re-registered), or a never-registered declaration that is registered now. Pure.
 */
export function driftResolved(d: DriftRow, rows: readonly StewardTriggerRow[], policy: StewardPolicy): boolean {
  const r = rows.find(x => x.graphId === d.graphId);
  const cls = classifyDrift(d, policy);
  if (cls === 'never-registered') return !!r;
  if (cls === 'stale-registered') return !!r && !!r.declSha && r.declSha !== d.registrySha;
  return false;
}

export function isLagging(row: StewardTriggerRow, nowMs: number, policy: StewardPolicy): boolean {
  if (row.stage !== 'live' || row.cadenceMs === null || row.cadenceMs <= 0) return false;
  const since = Date.parse(row.lastAt ?? row.registeredAt);
  return Number.isFinite(since) && nowMs - since > policy.lagCadenceFactor * row.cadenceMs;
}

/**
 * One steward cycle: rows ⊕ the last drift batch ⊕ the liaison actor set ⊕ last cycle's failure-retry counts per lane (⊕ HQ capacity facts)
 * → lanes, KPI and prescription rows. `actors` null = the map was unreadable → owner gap is not judged (never «gap» from a read failure).
 */
export function stewardCycle(input: {
  readonly rows: readonly StewardTriggerRow[];
  readonly drift: readonly DriftRow[];
  readonly actors: ReadonlySet<string> | null;
  readonly prevRetryWait: Readonly<Record<string, number>>;
  readonly nowMs: number;
  readonly policy: StewardPolicy;
  readonly capacity?: CapacityFacts | null;
}): StewardCycle {
  const { policy } = input;
  // liaison-map keys are upper-cased by its loader — compare the same way (a «guardian» row is the GUARDIAN lane, not an owner gap)
  const up = (o: string | null | undefined): string => (o ?? '').trim().toUpperCase() || '?';
  const rows = input.rows.map(r => ({ ...r, owner: up(r.owner) }));
  const actors = input.actors === null ? null : new Set([...input.actors].map(a => up(a)));
  // drift: an old batch (no install pass wrote since) is unmeasured, not current · rows the registry already answers are resolved
  const batchAt = input.drift.map(d => d.at).filter((a): a is string => typeof a === 'string').sort().pop();
  const batchAgeH = batchAt ? (input.nowMs - Date.parse(batchAt)) / 3_600_000 : null;
  const driftUnmeasuredH = batchAgeH !== null && batchAgeH > policy.driftBatchMaxAgeH ? Math.round(batchAgeH) : null;
  const allDrift = input.drift.map(d => ({ ...d, owner: d.owner === null ? null : up(d.owner) }));
  const resolved = allDrift.filter(d => driftResolved(d, rows, policy));
  const drift = driftUnmeasuredH !== null ? [] : allDrift.filter(d => !resolved.includes(d));
  const eventOnly = allDrift.filter(d => classifyDrift(d, policy) === 'event-only').length;
  const owners = new Set<string>([...rows.map(r => r.owner), ...drift.map(d => d.owner ?? '?')]);
  const lanes: Lane[] = [];
  const capacityByClass: Record<string, number> = {};
  for (const owner of [...owners].sort()) {
    const mine = rows.filter(r => r.owner === owner);
    const live = mine.filter(r => r.stage === 'live');
    const ids = (pred: (r: StewardTriggerRow) => boolean): string[] => live.filter(pred).map(r => r.graphId).sort();
    const waits = live.filter(r => r.lastStatus === 'retry-wait');
    const retryWait = waits.filter(r => classifyWait(r.lastError, policy) === 'failure').map(r => r.graphId).sort();
    const capacityWait = waits.filter(r => classifyWait(r.lastError, policy) !== 'failure').map(r => r.graphId).sort();
    for (const r of waits) { const c = classifyWait(r.lastError, policy); if (c !== 'failure') capacityByClass[c] = (capacityByClass[c] ?? 0) + 1; }
    const exception = ids(r => r.lastStatus === 'exception');
    const staleSkipped = ids(r => r.lastStatus === 'stale-skipped');
    const lagging = ids(r => isLagging(r, input.nowMs, policy));
    const drifts = drift.filter(d => (d.owner ?? '?') === owner);
    const driftStale = drifts.filter(d => classifyDrift(d, policy) === 'stale-registered').map(d => d.graphId).sort();
    const driftNever = drifts.filter(d => classifyDrift(d, policy) === 'never-registered').map(d => d.graphId).sort();
    const ownerGap = owner === '?' || policy.notExecutor.includes(owner) || (actors !== null && !actors.has(owner));
    const ratio = live.length ? retryWait.length / live.length : null;
    const prev = input.prevRetryWait[owner];
    const delta = typeof prev === 'number' ? retryWait.length - prev : null;
    const breaches: string[] = [];
    if (driftStale.length + driftNever.length > policy.driftMax) breaches.push('drift');
    if ((ratio !== null && ratio > policy.retryWaitRatioMax) || (delta !== null && delta >= policy.retryWaitSpike)) breaches.push('retry-wait');
    if (exception.length > policy.exceptionMax) breaches.push('exception');
    if (lagging.length) breaches.push('lag');
    // a gap matters only for something that still runs or should run — retired rows and events-only drift are not work to reassign
    const active = mine.filter(r => r.stage !== 'retired').length + driftStale.length + driftNever.length;
    if (ownerGap && active) breaches.push('owner-gap');
    lanes.push({ owner, registered: mine.length, live: live.length, retired: mine.filter(r => r.stage === 'retired').length, retryWait, capacityWait,
      retryWaitRatio: ratio, retryWaitDelta: delta, exception, staleSkipped, lagging, driftStale, driftNever, ownerGap, breaches });
  }
  const prescriptions = lanes.flatMap(l => lanePrescriptions(l, policy, rows));
  const ra = reassignProposals(rows, policy.reassign, actors, policy);
  prescriptions.push(...ra.rows);
  const sum = (f: (l: Lane) => number): number => lanes.reduce((a, l) => a + f(l), 0);
  const capacityWait = sum(l => l.capacityWait.length);
  if (input.capacity && capacityWait >= policy.capacity.waitMin) prescriptions.push(capacityPrescription(lanes, capacityByClass, input.capacity, policy));
  return {
    lanes,
    totals: { registered: rows.length, live: sum(l => l.live), retired: sum(l => l.retired), retryWait: sum(l => l.retryWait.length), capacityWait, capacityByClass,
      exception: sum(l => l.exception.length), staleSkipped: sum(l => l.staleSkipped.length), lagging: sum(l => l.lagging.length),
      driftStale: sum(l => l.driftStale.length), driftNever: sum(l => l.driftNever.length), driftResolved: resolved.length, driftUnmeasuredH, eventOnly,
      ownerGapTriggers: sum(l => (l.ownerGap ? l.registered - l.retired : 0)),
      reassign: { proposed: ra.proposed, applied: ra.applied, invalid: ra.invalid, gone: ra.gone, retired: ra.retired } },
    kpi: lanes.filter(l => l.breaches.length).length,
    prescriptions,
  };
}

function lanePrescriptions(l: Lane, policy: StewardPolicy, rows: readonly StewardTriggerRow[]): Prescription[] {
  const top = (xs: readonly string[]): string[] => xs.slice(0, policy.topIds);
  const to = l.ownerGap ? 'OP' : l.owner;
  const out: Prescription[] = [];
  const add = (kind: PrescriptionKind, actor: string, ids: readonly string[], why: string): void => {
    out.push({ key: `${l.owner}|${kind}`, lane: l.owner, kind, to: actor, graphIds: top(ids), count: ids.length, why });
  };
  if (l.driftStale.length) add('reregister', 'GUARDIAN', l.driftStale, `등록된 트리거 ${l.driftStale.length} 의 선언이 거절됨 — 지금 도는 행이 낡음`);
  if (l.driftNever.length) add('declaration-fix', to, l.driftNever, `선언 ${l.driftNever.length} 이 한 번도 등록 안 됨(선언 결함)`);
  const cause: string[] = [];
  if (l.breaches.includes('retry-wait')) cause.push(`실패 재시도 ${l.retryWait.length}/${l.live}${l.retryWaitDelta !== null && l.retryWaitDelta > 0 ? ` (+${l.retryWaitDelta})` : ''}`);
  if (l.breaches.includes('exception')) cause.push(`exception ${l.exception.length}`);
  if (l.breaches.includes('lag')) cause.push(`발화 지연 ${l.lagging.length}`);
  if (cause.length) {
    const ids = [...new Set([...(l.breaches.includes('exception') ? l.exception : []), ...(l.breaches.includes('retry-wait') ? l.retryWait : []), ...l.lagging])];
    add('cause-card', to, ids, `원인 카드 — ${cause.join(' · ')}`);
  }
  if (l.breaches.includes('owner-gap')) {
    const ids = rows.filter(r => r.owner === l.owner && r.stage !== 'retired').map(r => r.graphId).sort();
    if (ids.length) add('reassign-owner', 'OP', ids, `주인 ${l.owner} 은 실행 주인이 아님(또는 지도에 없음) — 트리거 ${ids.length} 재배정 제안 필요`);
  }
  return out;
}

/**
 * The HQ capacity prescription (one row · the run_concurrency policy owner): not a value change — the numbers the owner decides on.
 * Order = OP 12-17 (정정 10:5x): ① a declared member (derived by the admission rule or listed with its reason in trigger-registry.yaml)
 * KEEPS its seat — when one run is long and it holds the reserve for hours, the row asks to SHRINK the occupancy (incremental ·
 * remote run · compressed window), e.g. the DR backup t1 (12-13 · 15-min RPO) ② a member with no declared reason → its seat is
 * re-examined ③ CPU is the bottleneck when load per CPU is high (more slots = worse) ④ reserve use ⑤ heavy ordinary runs = offload.
 */
export function capacityPrescription(lanes: readonly Lane[], byClass: Readonly<Record<string, number>>, f: CapacityFacts, policy: StewardPolicy): Prescription {
  const c = policy.capacity;
  const waits = lanes.flatMap(l => l.capacityWait);
  const shrink = f.graphs.filter(g => g.member && g.memberWhy !== null && g.meanSec >= c.reserveLongRunSec && g.hours >= c.reserveHoggerHours).sort((a, b) => b.hours - a.hours);
  const undeclared = f.graphs.filter(g => g.member && g.memberWhy === null && g.hours >= c.reserveHoggerHours).sort((a, b) => b.hours - a.hours);
  const offload = f.graphs.filter(g => !g.member && g.meanSec >= c.offloadMeanSec).sort((a, b) => b.hours - a.hours).slice(0, c.offloadTop);
  const r1 = (x: number): number => Math.round(x * 10) / 10;
  const parts: string[] = [];
  for (const h of shrink) parts.push(`${h.graphId} 예약 유지(선언 ${h.memberWhy}) · 점유 줄이기 — 창 ${f.windowH}h 안 점유 ${r1(h.hours)}h · 런 ${h.runs} · 1회 평균 ${Math.round(h.meanSec)}s(런 전체 길이) → 증분·원격 실행·압축 창`);
  for (const h of undeclared) parts.push(`${h.graphId} 이 선언 사유 없이 감독 예약 칸을 ${f.windowH}h 중 ${r1(h.hours)}h 점유(${h.runs}회) → 예약 자격 재검토`);
  if (f.loadPerCpu !== null) parts.push(f.loadPerCpu >= c.loadPerCpuHigh
    ? `HQ 코어당 부하 ${r1(f.loadPerCpu)} = CPU 가 병목 — 칸 증설은 역효과`
    : `HQ 코어당 부하 ${r1(f.loadPerCpu)}`);
  if (f.reserve) parts.push(`감독 예약 ${f.reserve.slots} 중 평균 ${r1(f.reserve.mean)} · p90 ${f.reserve.p90} 사용 · 가득 ${f.reserve.fullPct}% → ${f.reserve.fullPct < 50 ? '예약 재배분' : '예약 유지'}`);
  if (f.ordinarySlots !== null) parts.push(`보통 몫 ${f.ordinarySlots}칸 · 용량 대기 ${waits.length}(${Object.entries(byClass).map(([k, v]) => `${k.replace('capacity:', '')} ${v}`).join(' · ')})`);
  if (offload.length) parts.push(`원격 오프로드 후보 ${offload.map(o => `${o.graphId}(${o.owner} · ${r1(o.hours)}h · 평균 ${Math.round(o.meanSec)}s)`).join(', ')}`);
  return {
    key: 'HQ|capacity', lane: 'HQ', kind: 'capacity', to: f.owner, graphIds: [...shrink.map(h => h.graphId), ...undeclared.map(h => h.graphId), ...offload.map(o => o.graphId)].slice(0, policy.topIds),
    count: waits.length, why: `용량 처방(값 변경 아님 · ${c.policyPath}) — ${parts.join(' · ')}`,
    evidence: { windowH: f.windowH, loadPerCpu: f.loadPerCpu, reserve: f.reserve, ordinarySlots: f.ordinarySlots, capacityWait: waits.length, byClass,
      reserveShrink: shrink.map(h => ({ graphId: h.graphId, why: h.memberWhy, hours: r1(h.hours), runs: h.runs, meanSec: Math.round(h.meanSec) })),
      reserveUndeclared: undeclared.map(h => ({ graphId: h.graphId, hours: r1(h.hours), runs: h.runs })),
      offload: offload.map(o => ({ graphId: o.graphId, owner: o.owner, hours: r1(o.hours), runs: o.runs, meanSec: Math.round(o.meanSec) })) },
  };
}

/** Rows to write now: a key already written within reopen_after_min with the same graph set is not written again. */
export function newPrescriptions(rx: readonly Prescription[], written: Readonly<Record<string, { at: string; ids: string }>>, nowMs: number, policy: StewardPolicy): Prescription[] {
  // r1c: a reassign-proposal row may sit under the suffix-less key (`from|reassign-proposal:to` · before reassignKey) — read
  // both; the id set still has to match, so a legacy row blocks only its own group, never a sibling group with the same pair.
  const seenFresh = (key: string, p: Prescription): boolean => {
    const w = written[key];
    return !!w && nowMs - Date.parse(w.at) < policy.reopenAfterMin * 60_000 && w.ids === p.graphIds.join(',');
  };
  return rx.filter(p => !(seenFresh(p.key, p) || (p.kind === 'reassign-proposal' && seenFresh(legacyReassignKey(p.key), p))));
}

/** The suffix-less key a reassign-proposal row had before reassignKey (`from|reassign-proposal:to#domain` → `from|reassign-proposal:to`). */
export const legacyReassignKey = (key: string): string => key.replace(/#.*$/u, '');

/** The «already written» map from the prescription ledger itself (newest row per key) — one source, survives a crash before state.json. */
export function writtenFromLedger(rows: readonly { key?: unknown; at?: unknown; graphIds?: unknown }[]): Record<string, { at: string; ids: string }> {
  const out: Record<string, { at: string; ids: string }> = {};
  for (const r of rows) {
    if (typeof r.key !== 'string' || typeof r.at !== 'string' || !Array.isArray(r.graphIds)) continue;
    if (!out[r.key] || out[r.key]!.at < r.at) out[r.key] = { at: r.at, ids: r.graphIds.join(',') };
  }
  return out;
}

/** The one KPI line (tick summary · latest.md head). */
export function stewardLine(c: StewardCycle): string {
  const t = c.totals;
  const pct = t.live ? Math.round((t.retryWait / t.live) * 100) : 0;
  const drift = t.driftUnmeasuredH !== null ? `드리프트 ?(묶음 ${t.driftUnmeasuredH}h 낡음)` : `드리프트 ${t.driftStale + t.driftNever}(등록 행 낡음 ${t.driftStale} · 미등록 ${t.driftNever} · 해소 ${t.driftResolved})`;
  return `트리거 감독: 레인 ${c.lanes.length}(이상 ${c.kpi}) · 등록 ${t.registered}(live ${t.live} · retired ${t.retired}) · 실패 재시도 ${t.retryWait}(${pct}%) · 용량 대기 ${t.capacityWait} · exception ${t.exception} · stale-skipped ${t.staleSkipped} · 발화 지연 ${t.lagging} · ${drift} · events 전용 오선택 ${t.eventOnly} · 주인 공백 트리거 ${t.ownerGapTriggers} · 재배정 제안 ${t.reassign.proposed}(적용 ${t.reassign.applied}${t.reassign.invalid ? ` · 받는 이 없음 ${t.reassign.invalid}` : ''}${t.reassign.retired ? ` · 은퇴 ${t.reassign.retired}` : ''}${t.reassign.gone ? ` · 사라진 id ${t.reassign.gone}` : ''}) · 처방 ${c.prescriptions.length}`;
}

/** latest.md — lanes worst-first. */
export function stewardPage(c: StewardCycle, at: string): string {
  const rows = [...c.lanes].sort((a, b) => b.breaches.length - a.breaches.length || b.registered - a.registered);
  const lines = [`# 트리거 감독 (${at})`, '', stewardLine(c), '', '| 레인(주인) | 등록 | live | 실패 재시도 | 용량 대기 | exception | 지연 | 드리프트(낡음/미등록) | 주인 공백 | 이상 |', '|---|---|---|---|---|---|---|---|---|---|'];
  for (const l of rows) {
    lines.push(`| ${l.owner} | ${l.registered} | ${l.live} | ${l.retryWait.length}${l.retryWaitRatio !== null ? ` (${Math.round(l.retryWaitRatio * 100)}%)` : ''}${l.retryWaitDelta ? ` Δ${l.retryWaitDelta > 0 ? '+' : ''}${l.retryWaitDelta}` : ''} | ${l.capacityWait.length} | ${l.exception.length} | ${l.lagging.length} | ${l.driftStale.length}/${l.driftNever.length} | ${l.ownerGap ? '예' : ''} | ${l.breaches.join(' · ')} |`);
  }
  if (c.prescriptions.length) {
    lines.push('', '## 처방 행', '');
    for (const p of c.prescriptions) lines.push(`- [${p.kind}] ${p.lane} → ${p.to} · ${p.count} · ${p.why} · ${p.graphIds.join(', ')}`);
  }
  return lines.join('\n') + '\n';
}
