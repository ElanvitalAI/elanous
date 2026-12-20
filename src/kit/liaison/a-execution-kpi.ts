// RNR-A-EXECUTION-KPI (0.4.2 P1 · 대표 06:1x 승인 · msg:251126):
// Observes accountable-actor (A) directive execution rate & non-execution reasons over a 1-hour window
// by binding target directives and A's concrete action events through a shared correlationId.
//
// Invariants:
// - Distinct buckets: executed (이행) · unexecuted (미이행) · waiting (대기) · pending_deadline (기한 미도래)
//   · duplicate (중복) · unobserved (관측 불명).
// - Valid denominator (유효 분모) = executed + unexecuted (waiting · pending_deadline · duplicate · unobserved excluded).
// - Simple receipt / ack (kind: 'ack') is NEVER counted as execution.
// - Absent action event stream (actions === null or actor in unobservedActors) is classified as unobserved (관측 불명),
//   never inferred as 0% or 100%.
// - Renders for BOTH the situation board (situationLine / situationBlock) and hourly retro (formatAExecutionRetroSection).

import { stageLabel } from '../../org/stage-label.js';

const ONE_HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

export interface DirectiveRecord {
  readonly id: string;
  readonly correlationId: string;
  readonly accountable: string;
  readonly domain?: string | null;
  readonly issuedAt: string;
  /** Optional explicit due timestamp (ISO); defaults to issuedAt + slaMin (or windowMs). */
  readonly dueAt?: string | null;
  readonly slaMin?: number | null;
  readonly summary?: string;
}

export type ActionEventKind = 'ack' | 'executed' | 'failed' | 'refused' | 'waiting';

export interface ActorActionEvent {
  readonly eventId: string;
  readonly correlationId: string;
  readonly actor: string;
  readonly kind: ActionEventKind;
  readonly at: string;
  readonly reason?: string | null;
  readonly action?: string | null;
}

export type DirectiveOutcomeStatus =
  | 'executed'
  | 'unexecuted'
  | 'waiting'
  | 'pending_deadline'
  | 'duplicate'
  | 'unobserved';

export interface ClassifiedDirective {
  readonly id: string;
  readonly correlationId: string;
  readonly accountable: string;
  readonly domain: string | null;
  readonly issuedAt: string;
  readonly dueAt: string;
  readonly status: DirectiveOutcomeStatus;
  readonly inValidDenominator: boolean;
  readonly ackOnly: boolean;
  readonly matchedEventIds: readonly string[];
  readonly reason: string | null;
}

export interface AExecutionCounts {
  readonly totalInWindow: number;
  readonly validDenominator: number;
  readonly executed: number;
  readonly unexecuted: number;
  readonly waiting: number;
  readonly pendingDeadline: number;
  readonly duplicate: number;
  readonly unobserved: number;
}

export interface NonExecutionReasonRow {
  readonly reason: string;
  readonly count: number;
  readonly correlationIds: readonly string[];
  readonly accountables: readonly string[];
}

export interface AccountableExecutionBreakdown {
  readonly accountable: string;
  readonly counts: AExecutionCounts;
  /** Execution percentage (0..100, 1 decimal) when validDenominator > 0; null otherwise. */
  readonly executionRatePct: number | null;
  readonly unexecutedReasons: readonly NonExecutionReasonRow[];
}

export interface AExecutionKpiSummary {
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly windowMin: number;
  readonly observable: boolean;
  readonly counts: AExecutionCounts;
  /** Execution percentage (0..100, 1 decimal) when observable && validDenominator > 0; null otherwise. */
  readonly executionRatePct: number | null;
  readonly byAccountable: readonly AccountableExecutionBreakdown[];
  readonly unexecutedReasons: readonly NonExecutionReasonRow[];
  readonly items: readonly ClassifiedDirective[];
  /** Why the KPI is unobservable (관측 불명); null when observable. */
  readonly unobservedReason: UnobservedReason | null;
  /** Unexecuted split: receipt-only (ack, no action) vs event-absent (nothing at all) — kept separate. */
  readonly unexecutedSplit: { readonly receiptOnly: number; readonly eventAbsent: number; readonly failedOrRefused: number };
}

export type UnobservedReason = 'directives_read_failed' | 'actions_read_failed' | 'actions_source_absent' | 'actions_empty';

export interface ComputeAExecutionKpiInput {
  /** Directive stream; pass `null` when the directive read failed (yields unobserved). */
  readonly directives: readonly DirectiveRecord[] | null;
  /** Action event stream; pass `null` when the event source is unavailable/absent (yields unobserved). */
  readonly actions: readonly ActorActionEvent[] | null;
  readonly now: Date;
  readonly windowMs?: number;
  /** Actors whose action telemetry stream is unavailable in this window (classified as unobserved). */
  readonly unobservedActors?: readonly string[];
  /** Set when `actions === null` because the read threw (vs. source simply absent). */
  readonly actionsReadFailed?: boolean;
}

const normSeat = (s: string): string => s.trim().toUpperCase();
const normCorr = (s: string): string => s.trim();

function emptyCounts(): {
  totalInWindow: number;
  validDenominator: number;
  executed: number;
  unexecuted: number;
  waiting: number;
  pendingDeadline: number;
  duplicate: number;
  unobserved: number;
} {
  return {
    totalInWindow: 0,
    validDenominator: 0,
    executed: 0,
    unexecuted: 0,
    waiting: 0,
    pendingDeadline: 0,
    duplicate: 0,
    unobserved: 0,
  };
}

function pctOf(executed: number, validDenominator: number): number | null {
  if (validDenominator <= 0) return null;
  return Math.round((executed / validDenominator) * 1000) / 10;
}

function buildReasonRows(items: readonly ClassifiedDirective[]): NonExecutionReasonRow[] {
  const map = new Map<string, { count: number; corr: Set<string>; actors: Set<string> }>();
  for (const it of items) {
    if (it.status !== 'unexecuted') continue;
    const key = it.reason?.trim() || '사유 미기재';
    const cur = map.get(key) ?? { count: 0, corr: new Set<string>(), actors: new Set<string>() };
    cur.count += 1;
    cur.corr.add(it.correlationId);
    cur.actors.add(it.accountable);
    map.set(key, cur);
  }
  return [...map.entries()]
    .map(([reason, v]) => ({
      reason,
      count: v.count,
      correlationIds: [...v.corr].sort(),
      accountables: [...v.actors].sort(),
    }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

function tallyItems(items: readonly ClassifiedDirective[]): AExecutionCounts {
  const c = emptyCounts();
  c.totalInWindow = items.length;
  for (const it of items) {
    if (it.status === 'executed') { c.executed++; c.validDenominator++; }
    else if (it.status === 'unexecuted') { c.unexecuted++; c.validDenominator++; }
    else if (it.status === 'waiting') c.waiting++;
    else if (it.status === 'pending_deadline') c.pendingDeadline++;
    else if (it.status === 'duplicate') c.duplicate++;
    else if (it.status === 'unobserved') c.unobserved++;
  }
  return c;
}

/** Compute 1-hour accountable-actor directive execution KPI with correlation binding. */
export function computeAExecutionKpi(input: ComputeAExecutionKpiInput): AExecutionKpiSummary {
  const windowMs = input.windowMs ?? ONE_HOUR_MS;
  const nowMs = input.now.getTime();
  const startMs = nowMs - windowMs;
  const unobservedSet = new Set((input.unobservedActors ?? []).map(normSeat));
  const directivesList = input.directives ?? [];
  const directivesReadable = input.directives !== null;
  // Empty event input (0 events) with in-window directives cannot distinguish "nothing done" from "no telemetry" → unobserved.
  const actionsEmpty = input.actions !== null && input.actions.length === 0;
  const streamAvailable = directivesReadable && input.actions !== null && !actionsEmpty;

  // Filter directives inside [startMs, nowMs] and sort deterministically by issuedAt then id.
  const inWindow = directivesList
    .filter((d) => {
      const t = Date.parse(d.issuedAt);
      return Number.isFinite(t) && t >= startMs && t <= nowMs;
    })
    .sort((a, b) => Date.parse(a.issuedAt) - Date.parse(b.issuedAt) || a.id.localeCompare(b.id));

  // Index valid actions by (actor, correlationId).
  const actionIndex = new Map<string, ActorActionEvent[]>();
  if (input.actions) {
    for (const ev of input.actions) {
      const t = Date.parse(ev.at);
      if (!Number.isFinite(t) || t > nowMs) continue;
      const key = `${normSeat(ev.actor)}\u0000${normCorr(ev.correlationId)}`;
      const list = actionIndex.get(key) ?? [];
      list.push(ev);
      actionIndex.set(key, list);
    }
    for (const list of actionIndex.values()) {
      list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.eventId.localeCompare(b.eventId));
    }
  }

  const seenCanonical = new Set<string>();
  const items: ClassifiedDirective[] = [];

  for (const d of inWindow) {
    const accountable = normSeat(d.accountable);
    const correlationId = normCorr(d.correlationId);
    const issuedMs = Date.parse(d.issuedAt);
    const dueMs = d.dueAt && Number.isFinite(Date.parse(d.dueAt))
      ? Date.parse(d.dueAt)
      : typeof d.slaMin === 'number' && d.slaMin > 0
        ? issuedMs + d.slaMin * MINUTE_MS
        : issuedMs + windowMs;
    const dueAt = new Date(dueMs).toISOString();
    const dedupeKey = `${accountable}\u0000${correlationId}`;

    if (seenCanonical.has(dedupeKey)) {
      items.push({
        id: d.id,
        correlationId,
        accountable,
        domain: d.domain ?? null,
        issuedAt: d.issuedAt,
        dueAt,
        status: 'duplicate',
        inValidDenominator: false,
        ackOnly: false,
        matchedEventIds: [],
        reason: '동일 상관 ID 중복 지시',
      });
      continue;
    }
    seenCanonical.add(dedupeKey);

    if (!streamAvailable || unobservedSet.has(accountable)) {
      items.push({
        id: d.id,
        correlationId,
        accountable,
        domain: d.domain ?? null,
        issuedAt: d.issuedAt,
        dueAt,
        status: 'unobserved',
        inValidDenominator: false,
        ackOnly: false,
        matchedEventIds: [],
        reason: '행동 사건 원천 부재(관측 불명)',
      });
      continue;
    }

    const correlated = (actionIndex.get(dedupeKey) ?? []).filter((ev) => Date.parse(ev.at) >= issuedMs);
    const matchedEventIds = correlated.map((ev) => ev.eventId);
    const executedEv = correlated.find((ev) => ev.kind === 'executed');
    const failedOrRefusedEv = correlated.find((ev) => ev.kind === 'failed' || ev.kind === 'refused');
    const waitingEv = correlated.find((ev) => ev.kind === 'waiting');
    const ackOnly = correlated.length > 0 && correlated.every((ev) => ev.kind === 'ack');

    if (executedEv) {
      items.push({
        id: d.id,
        correlationId,
        accountable,
        domain: d.domain ?? null,
        issuedAt: d.issuedAt,
        dueAt,
        status: 'executed',
        inValidDenominator: true,
        ackOnly: false,
        matchedEventIds,
        reason: executedEv.action ?? executedEv.reason ?? null,
      });
      continue;
    }

    if (failedOrRefusedEv) {
      items.push({
        id: d.id,
        correlationId,
        accountable,
        domain: d.domain ?? null,
        issuedAt: d.issuedAt,
        dueAt,
        status: 'unexecuted',
        inValidDenominator: true,
        ackOnly: false,
        matchedEventIds,
        reason: failedOrRefusedEv.reason?.trim()
          || (failedOrRefusedEv.kind === 'refused' ? '권한/정책 거부' : '실행 실패'),
      });
      continue;
    }

    if (waitingEv) {
      items.push({
        id: d.id,
        correlationId,
        accountable,
        domain: d.domain ?? null,
        issuedAt: d.issuedAt,
        dueAt,
        status: 'waiting',
        inValidDenominator: false,
        ackOnly: false,
        matchedEventIds,
        reason: waitingEv.reason?.trim() || '외부 대기',
      });
      continue;
    }

    if (nowMs < dueMs) {
      items.push({
        id: d.id,
        correlationId,
        accountable,
        domain: d.domain ?? null,
        issuedAt: d.issuedAt,
        dueAt,
        status: 'pending_deadline',
        inValidDenominator: false,
        ackOnly,
        matchedEventIds,
        reason: ackOnly ? '단순 접수·기한 미도래' : '기한 미도래',
      });
      continue;
    }

    // Past due with no execution or waiting event → unexecuted (simple ack is NOT execution).
    items.push({
      id: d.id,
      correlationId,
      accountable,
      domain: d.domain ?? null,
      issuedAt: d.issuedAt,
      dueAt,
      status: 'unexecuted',
      inValidDenominator: true,
      ackOnly,
      matchedEventIds,
      reason: ackOnly ? '단순 접수만 존재(행동 사건 없음)' : '기한 경과·행동 사건 없음',
    });
  }

  const counts = tallyItems(items);
  const unobservedReason: UnobservedReason | null = !directivesReadable
    ? 'directives_read_failed'
    : input.actions === null
      ? (input.actionsReadFailed ? 'actions_read_failed' : 'actions_source_absent')
      : actionsEmpty && counts.totalInWindow > 0 ? 'actions_empty' : null;
  const unexecutedSplit = {
    receiptOnly: items.filter((i) => i.status === 'unexecuted' && i.ackOnly).length,
    eventAbsent: items.filter((i) => i.status === 'unexecuted' && !i.ackOnly && i.matchedEventIds.length === 0).length,
    failedOrRefused: items.filter((i) => i.status === 'unexecuted' && i.matchedEventIds.length > 0 && !i.ackOnly).length,
  };
  const observable = unobservedReason === null && (counts.totalInWindow === 0 || counts.unobserved < (counts.totalInWindow - counts.duplicate));
  const byActorMap = new Map<string, ClassifiedDirective[]>();
  for (const it of items) {
    const list = byActorMap.get(it.accountable) ?? [];
    list.push(it);
    byActorMap.set(it.accountable, list);
  }
  const byAccountable: AccountableExecutionBreakdown[] = [...byActorMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([accountable, actorItems]) => {
      const actorCounts = tallyItems(actorItems);
      return {
        accountable,
        counts: actorCounts,
        executionRatePct: pctOf(actorCounts.executed, actorCounts.validDenominator),
        unexecutedReasons: buildReasonRows(actorItems),
      };
    });

  return {
    windowStart: new Date(startMs).toISOString(),
    windowEnd: input.now.toISOString(),
    windowMin: Math.round(windowMs / MINUTE_MS),
    observable,
    counts,
    executionRatePct: observable ? pctOf(counts.executed, counts.validDenominator) : null,
    byAccountable,
    unexecutedReasons: buildReasonRows(items),
    items,
    unobservedReason: observable ? null : (unobservedReason ?? 'actions_source_absent'),
    unexecutedSplit,
  };
}

/** Read-failure-safe wrapper: a throwing loader yields 관측 불명 instead of an exception or a fake rate. */
export function computeAExecutionKpiSafe(
  loadDirectives: () => readonly DirectiveRecord[],
  loadActions: () => readonly ActorActionEvent[] | null,
  now: Date,
  opts: { readonly windowMs?: number; readonly unobservedActors?: readonly string[] } = {},
): AExecutionKpiSummary {
  let directives: readonly DirectiveRecord[] | null = null;
  let actions: readonly ActorActionEvent[] | null = null;
  let actionsReadFailed = false;
  try { directives = loadDirectives(); } catch { directives = null; }
  try { actions = loadActions(); } catch { actions = null; actionsReadFailed = true; }
  return computeAExecutionKpi({ directives, actions, actionsReadFailed, now, ...opts });
}

export interface ExistingMeterCounts {
  readonly executed: number;
  readonly unexecuted: number;
  readonly duplicate?: number;
}

export interface MeterCrossCheck {
  readonly agree: boolean;
  readonly diffs: readonly string[];
}

/**
 * Cross-check this KPI against counts from an existing meter. Reuses the existing meter's numbers (no second meter);
 * only reports disagreement. Unobservable KPI never "agrees" (관측 불명).
 */
export function crossCheckExistingMeter(kpi: AExecutionKpiSummary, existing: ExistingMeterCounts): MeterCrossCheck {
  if (!kpi.observable) return { agree: false, diffs: [`관측 불명(${kpi.unobservedReason ?? 'unknown'}) — 대조 불가`] };
  const diffs: string[] = [];
  if (kpi.counts.executed !== existing.executed) diffs.push(`이행 ${kpi.counts.executed} ≠ 기존 ${existing.executed}`);
  if (kpi.counts.unexecuted !== existing.unexecuted) diffs.push(`미이행 ${kpi.counts.unexecuted} ≠ 기존 ${existing.unexecuted}`);
  if (existing.duplicate !== undefined && kpi.counts.duplicate !== existing.duplicate) diffs.push(`중복 ${kpi.counts.duplicate} ≠ 기존 ${existing.duplicate}`);
  return { agree: diffs.length === 0, diffs };
}

/** One-line situation-board representation of A's directive execution KPI. */
export function aExecutionSituationLine(kpi: AExecutionKpiSummary | null | undefined, opts: { readonly stable?: boolean } = {}): string {
  if (!kpi) return '';
  if (!kpi.observable) {
    return `책임자 이행률 관측불명(사건 원천 부재 · 사유 ${kpi.unobservedReason ?? '-'} · 대상 ${kpi.counts.totalInWindow}건 · 관측불명 ${kpi.counts.unobserved} · 중복 ${kpi.counts.duplicate})`;
  }
  const c = kpi.counts;
  const rateText = kpi.executionRatePct === null
    ? `—(유효분모 0)`
    : `${opts.stable ? Math.round(kpi.executionRatePct / 5) * 5 : kpi.executionRatePct.toFixed(1)}%(${c.executed}/${c.validDenominator})`;
  const detail = `이행 ${c.executed} · 미이행 ${c.unexecuted} · 대기 ${c.waiting} · 기한미도래 ${c.pendingDeadline} · 중복 ${c.duplicate} · 관측불명 ${c.unobserved}`;
  const reasons = kpi.unexecutedReasons.slice(0, 3).map((r) => `${r.reason} ${r.count}`).join('·');
  return `책임자 이행률 ${rateText} [${detail}]${reasons ? ` · 미이행 사유 ${reasons}` : ''}`;
}

/** Structured hourly retro section for A's directive execution KPI and non-execution reasons. */
export function formatAExecutionRetroSection(kpi: AExecutionKpiSummary): string {
  const c = kpi.counts;
  const lines: string[] = [
    `## 매시 회고 · 책임자(A) 지시 이행률 (${kpi.windowMin}분 창: ${kpi.windowStart} ~ ${kpi.windowEnd})`,
  ];
  if (!kpi.observable) {
    lines.push(`- 상태: 관측 불명(행동 사건 원천 부재) · 사유 ${kpi.unobservedReason ?? '-'} · 대상 ${c.totalInWindow}건 · 관측불명 ${c.unobserved} · 중복 ${c.duplicate}`);
    return lines.join('\n');
  }
  const rate = kpi.executionRatePct === null ? '— (유효 분모 0)' : `${kpi.executionRatePct.toFixed(1)}% (${c.executed}/${c.validDenominator})`;
  lines.push(`- 전체 이행률: ${rate} · 유효분모 ${c.validDenominator} · 이행 ${c.executed} · 미이행 ${c.unexecuted} · 대기 ${c.waiting} · 기한미도래 ${c.pendingDeadline} · 중복 ${c.duplicate} · 관측불명 ${c.unobserved}`);
  if (kpi.byAccountable.length) {
    lines.push('- 책임자(A)별 집계:');
    for (const row of kpi.byAccountable) {
      const rc = row.counts;
      const rRate = row.executionRatePct === null ? '—' : `${row.executionRatePct.toFixed(1)}%`;
      lines.push(`  - ${stageLabel(row.accountable)}: 이행률 ${rRate} (유효분모 ${rc.validDenominator} · 이행 ${rc.executed} · 미이행 ${rc.unexecuted} · 대기 ${rc.waiting} · 기한미도래 ${rc.pendingDeadline} · 중복 ${rc.duplicate} · 관측불명 ${rc.unobserved})`);
    }
  }
  lines.push(`- 미이행 구분: 단순 접수만 ${kpi.unexecutedSplit.receiptOnly} · 사건 부재 ${kpi.unexecutedSplit.eventAbsent} · 실패/거부 ${kpi.unexecutedSplit.failedOrRefused}`);
  if (kpi.unexecutedReasons.length) {
    lines.push('- 미이행 사유:');
    for (const r of kpi.unexecutedReasons) {
      lines.push(`  - ${r.reason}: ${r.count}건 (${r.accountables.map(id => stageLabel(id)).join(', ')} · 상관ID ${r.correlationIds.join(', ')})`);
    }
  } else {
    lines.push('- 미이행 사유: 없음');
  }
  return lines.join('\n');
}
