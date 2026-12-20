// JUD-LOOP-SIGN (대표 11-29 11:3x) — the judge queue kit: one lane per «judge now» cell, the human-judge wake with readback, and
// the wait-age KPI. Pure (no fs except the policy loader) — the judge butler body executes the wakes it plans.
//
// S: 0.3.40 green-triage «judge now 18» while the butler signed none · the human ones were mailed once and never read back ·
//    every judge seat IDLE (#40809: judge seats pull no maker work, so nothing else woke them).
// C: green-triage counted «merged PR + any receipt»; the butler judges every bound PR (same-head receipt · focused exit 0 ·
//    E4 cell's own run · sim receipt · security-4 · veto · HOLD). Two predicates — the list could never shrink.
// A: lanes come from the butler's own verdict kinds (no text parsing): butler = it signs · jud = a human judge cell
//    (security-4 · HOLD · veto) · evidence = what is missing is evidence (the cell's owner produces it). A jud cell whose
//    reason is in `wake_for` is woken down `rota`; no start within `readback_min` → the next seat; rota spent → `escalate_to`.
// 세 얼굴: 관측 = last-tick.json queue ⊕ kpi.judgeQueueMedianWaitMin · 판단 근거 = graphs/policies/judge-queue.yaml ·
//          수복과 인계 = wake → readback → next judge seat → L0 card.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export type QueueLane = 'butler' | 'jud' | 'evidence';
/** Structured reason — set from the butler's verdict kind and state, never read back out of a why line. */
export type QueueReason = 'signable' | 'security-4' | 'hold' | 'veto' | 'missing' | 'sign-refused' | 'review-wait';
export const QUEUE_REASONS: readonly QueueReason[] = ['signable', 'security-4', 'hold', 'veto', 'missing', 'sign-refused', 'review-wait'];
// YELLOW-WITH-MERGED-PR-TRIAGE (12-18 21:2x · 36 merged-PR cells yellow): a sign refused only because the contract's next slot is a
// review (review_core · security) on the landed head is not evidence a hand can produce — it waits on the review/judge lane
// ('jud'), so green-triage files it as «judge now» and `eln work next` stops handing it back (손 재배정 금지).
const LANE: Readonly<Record<QueueReason, QueueLane>> = {
  signable: 'butler', 'security-4': 'jud', hold: 'jud', veto: 'jud', missing: 'evidence', 'sign-refused': 'evidence', 'review-wait': 'jud',
};
export const laneOf = (reason: QueueReason): QueueLane => LANE[reason];

/** The structured reason of a judged, unsigned yellow cell — from the butler's verdict kind and state (the same order as its
 *  not-signed line: missing · security-4 · veto · HOLD · refused at sign time · else signable). */
export function queueReasonFor(kind: 'sign' | 'missing' | 'security', flags: { readonly vetoed: boolean; readonly held: boolean; readonly refused: boolean; readonly reviewWait?: boolean }): QueueReason {
  if (kind === 'missing') return 'missing';
  if (kind === 'security') return 'security-4';
  if (flags.vetoed) return 'veto';
  if (flags.held) return 'hold';
  if (flags.refused && flags.reviewWait) return 'review-wait';
  return flags.refused ? 'sign-refused' : 'signable';
}

export interface QueueRow { readonly cell: string; readonly lane: QueueLane; readonly reason: QueueReason; readonly why: string; readonly since: string }

export interface JudgeQueuePolicy {
  readonly readbackMin: number;
  readonly rota: readonly string[];
  readonly wakeFor: readonly QueueReason[];
  readonly wakeKind: string;
  readonly escalateTo: string | null;
  readonly triageFreshMin: number;
  /** Loader note (unreadable / malformed YAML) — null when the file was read. */
  readonly error: string | null;
}

export const judgeQueuePolicyPath = (): string => fileURLToPath(new URL('../../../graphs/policies/judge-queue.yaml', import.meta.url));
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const posInt = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);

/** graphs/policies/judge-queue.yaml · unreadable or malformed → no wakes (rota empty) with the reason, never a guessed seat. */
export function loadJudgeQueuePolicy(path: string = judgeQueuePolicyPath()): JudgeQueuePolicy {
  const off = (error: string): JudgeQueuePolicy => ({ readbackMin: 15, rota: [], wakeFor: [], wakeKind: 'request', escalateTo: null, triageFreshMin: 30, error });
  let y: unknown;
  try { y = parse(readFileSync(path, 'utf8')); } catch (e) { return off(`judge-queue policy unreadable: ${String(e).slice(0, 120)}`); }
  if (!isRecord(y)) return off('judge-queue policy: not a mapping');
  const readbackMin = posInt(y.readback_min); const triageFreshMin = posInt(y.triage_fresh_min);
  const rota = Array.isArray(y.rota) ? y.rota.filter((s): s is string => typeof s === 'string' && !!s.trim()).map(s => s.trim()) : [];
  const wakeFor = Array.isArray(y.wake_for) ? y.wake_for.filter((s): s is QueueReason => typeof s === 'string' && (QUEUE_REASONS as readonly string[]).includes(s) && LANE[s as QueueReason] === 'jud') : [];
  if (!readbackMin || !triageFreshMin || !rota.length) return off('judge-queue policy: readback_min · triage_fresh_min (positive integers) and a non-empty rota are required');
  return {
    readbackMin, rota: [...new Set(rota)], wakeFor, triageFreshMin, error: null,
    wakeKind: typeof y.wake_kind === 'string' && y.wake_kind.trim() ? y.wake_kind.trim() : 'request',
    escalateTo: typeof y.escalate_to === 'string' && y.escalate_to.trim() ? y.escalate_to.trim() : null,
  };
}

export interface WakeEntry {
  /** rota index of the seat woken last */
  readonly attempt: number;
  readonly seat: string;
  readonly wokeAt: string;
  /** the woken seat updated the cell after the wake — readback met, no more wakes */
  readonly startedAt?: string;
  readonly escalatedAt?: string;
}
export interface JudgeQueueLedger {
  /** cell → first tick it sat in the queue (any lane) — the wait age */
  readonly since: Readonly<Record<string, string>>;
  readonly wake: Readonly<Record<string, WakeEntry>>;
}
export const emptyQueueLedger = (): JudgeQueueLedger => ({ since: {}, wake: {} });

export interface QueueIn { readonly cell: string; readonly reason: QueueReason; readonly why: string }
export interface CellTouch { readonly updatedAt?: string; readonly updatedBy?: string }
export type WakeAction =
  | { readonly kind: 'wake'; readonly cell: string; readonly seat: string; readonly attempt: number; readonly key: string; readonly why: string }
  | { readonly kind: 'escalate'; readonly cell: string; readonly to: string; readonly key: string; readonly why: string };
export interface QueueKpi {
  readonly size: number;
  readonly butler: number;
  readonly jud: number;
  readonly evidence: number;
  /** median minutes the queued cells have waited (all lanes) · 0 when empty */
  readonly judgeQueueMedianWaitMin: number;
  /** oldest human judge cell (lane jud) in minutes · 0 when none */
  readonly humanWaitMaxMin: number;
  readonly woken: number;
  readonly started: number;
}
export interface QueuePlan { readonly rows: QueueRow[]; readonly actions: WakeAction[]; readonly ledger: JudgeQueueLedger; readonly kpi: QueueKpi }

const seatOf = (by: string | undefined): string => (by ?? '').split('/')[0]!.trim().toUpperCase();
const minutes = (fromIso: string, nowMs: number): number => Math.max(0, Math.floor((nowMs - Date.parse(fromIso)) / 60_000));
const median = (xs: readonly number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};

/**
 * Pure: queue rows ⊕ the wakes this tick ⊕ the next ledger ⊕ the KPI.
 * `prior` = an earlier one-shot mail per cell that already woke the first rota seat (the butler's security-4 card to its L0)
 * — counted as wake #0 so the readback starts from it instead of mailing the same seat twice.
 */
export function planJudgeQueue(input: readonly QueueIn[], ledger: JudgeQueueLedger, cells: ReadonlyMap<string, CellTouch>, policy: JudgeQueuePolicy, now: Date,
  prior: Readonly<Record<string, { readonly seat: string; readonly at: string }>> = {}): QueuePlan {
  const nowIso = now.toISOString(); const nowMs = now.getTime(); const readbackMs = policy.readbackMin * 60_000;
  const since: Record<string, string> = {}; const wake: Record<string, WakeEntry> = {};
  const rows: QueueRow[] = []; const actions: WakeAction[] = [];
  let started = 0;
  for (const q of input) {
    const s = ledger.since[q.cell] ?? nowIso; since[q.cell] = s;
    rows.push({ cell: q.cell, lane: laneOf(q.reason), reason: q.reason, why: q.why, since: s });
    if (laneOf(q.reason) !== 'jud' || !policy.wakeFor.includes(q.reason) || !policy.rota.length) continue;
    let e: WakeEntry | undefined = ledger.wake[q.cell];
    const p = prior[q.cell];
    if (!e && p && seatOf(p.seat) === seatOf(policy.rota[0])) e = { attempt: 0, seat: policy.rota[0]!, wokeAt: p.at };
    const touch = cells.get(q.cell);
    if (e && !e.startedAt && touch?.updatedAt && Date.parse(touch.updatedAt) > Date.parse(e.wokeAt) && seatOf(touch.updatedBy) === seatOf(e.seat)) e = { ...e, startedAt: touch.updatedAt };
    if (e?.startedAt) { started++; wake[q.cell] = e; continue; }
    if (!e) {
      const seat = policy.rota[0]!;
      actions.push({ kind: 'wake', cell: q.cell, seat, attempt: 0, key: `jud-wake:${q.cell}:0`, why: q.why });
      wake[q.cell] = { attempt: 0, seat, wokeAt: nowIso };
      continue;
    }
    if (nowMs - Date.parse(e.wokeAt) < readbackMs || e.escalatedAt) { wake[q.cell] = e; continue; }
    const next = e.attempt + 1;
    if (next < policy.rota.length) {
      const seat = policy.rota[next]!;
      actions.push({ kind: 'wake', cell: q.cell, seat, attempt: next, key: `jud-wake:${q.cell}:${next}`, why: `${e.seat} ${policy.readbackMin}분 안에 판정 착수 없음 → 다음 판정 자리 · ${q.why}` });
      wake[q.cell] = { attempt: next, seat, wokeAt: nowIso };
    } else if (policy.escalateTo) {
      actions.push({ kind: 'escalate', cell: q.cell, to: policy.escalateTo, key: `jud-wake:${q.cell}:escalate`, why: `판정 자리 ${policy.rota.length}곳 모두 ${policy.readbackMin}분 안에 착수 없음 · ${q.why}` });
      wake[q.cell] = { ...e, escalatedAt: nowIso };
    } else wake[q.cell] = e;
  }
  const waits = rows.map(r => minutes(r.since, nowMs));
  const human = rows.filter(r => r.lane === 'jud').map(r => minutes(r.since, nowMs));
  const kpi: QueueKpi = {
    size: rows.length, butler: rows.filter(r => r.lane === 'butler').length, jud: rows.filter(r => r.lane === 'jud').length, evidence: rows.filter(r => r.lane === 'evidence').length,
    judgeQueueMedianWaitMin: median(waits), humanWaitMaxMin: human.length ? Math.max(...human) : 0,
    woken: Object.keys(wake).length, started,
  };
  return { rows, actions, ledger: { since, wake }, kpi };
}

/** The wake mail — short, the cell, the reason, the readback deadline and the next step. */
export function wakeBody(a: WakeAction, policy: JudgeQueuePolicy): string {
  if (a.kind === 'escalate') return `[판정 집사 → ${a.to} · 판정 대기 올림] ${a.cell}: ${a.why} — 판정 자리 배치 또는 직접 판정`;
  return `[판정 집사 → ${a.seat} · 판정 요청 ${a.attempt + 1}/${policy.rota.length}] ${a.cell}: ${a.why} — ${policy.readbackMin}분 안에 이 칸을 갱신(판정 착수)하지 않으면 다음 판정 자리로 넘긴다`;
}

/** The butler's last queue as green-triage reads it (last-tick.json `queue`) — null when absent, malformed or stale. */
export interface ButlerQueueSnapshot { readonly at: string; readonly rows: ReadonlyArray<Pick<QueueRow, 'cell' | 'lane' | 'reason' | 'why'>> }
export function freshButlerQueue(raw: unknown, now: Date, policy: Pick<JudgeQueuePolicy, 'triageFreshMin'>): { snapshot: ButlerQueueSnapshot | null; note: string | null } {
  if (raw === null || raw === undefined) return { snapshot: null, note: null }; // no butler on this instance
  if (!isRecord(raw) || typeof raw.at !== 'string' || !Array.isArray(raw.queue)) return { snapshot: null, note: 'judge butler queue: none in last-tick.json (older butler build) — lanes not applied' };
  const age = minutes(raw.at, now.getTime());
  if (!Number.isFinite(Date.parse(raw.at)) || age > policy.triageFreshMin) return { snapshot: null, note: `judge butler queue stale (${age} min > ${policy.triageFreshMin}) — lanes not applied` };
  const rows = raw.queue.filter((r): r is QueueRow => isRecord(r) && typeof r.cell === 'string' && typeof r.reason === 'string' && (QUEUE_REASONS as readonly string[]).includes(r.reason))
    .map(r => ({ cell: r.cell, lane: laneOf(r.reason), reason: r.reason, why: typeof r.why === 'string' ? r.why : '' }));
  return { snapshot: { at: raw.at, rows }, note: null };
}
