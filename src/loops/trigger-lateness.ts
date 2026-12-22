// TRIGGER-WINDOW-LATENESS — lateness is measured from the window a run was scheduled for, and a skipped window is counted.
//
// The goal deadline starts at dispatch and a cap-deferred window ends as `stale-skipped`, so neither is a failure: on 12-22 the hourly
// landing audit ran 25–57 minutes late or not at all in 9 of 9 windows and nobody was told (9 h: 2,914 windows done · 7,597 skipped).
// One incident for the whole host (never one per loop): it opens on a missed period or on many late loops, and clears with a margin.
import type { Database } from 'bun:sqlite';
import type { LatePolicy, StretchPolicy } from './trigger-memo.js';

const aMinute = 60_000; // unit
export interface LateSubject { readonly graphId: string; readonly cadenceMs: number | null; readonly goalDeadlineMin: number; readonly registeredAt: string }
export interface LateLoop { readonly graphId: string; readonly due: string; readonly lateMin: number; /** a whole scheduled period went by without a run */ readonly missedPeriod: boolean }
/** A loop that starts far less often than its clock asks: `everyMin` = the clock · `realMin` = what it really got (null = never ran). */
export interface StretchedLoop { readonly graphId: string; readonly due: number; readonly ran: number; readonly everyMin: number; readonly realMin: number | null; readonly runMin: number | null }
export interface Lateness { readonly late: readonly LateLoop[]; readonly stretched?: readonly StretchedLoop[]; readonly stretchHours?: number; readonly skipped: number; readonly done: number; readonly sinceMin: number }

/** Pure: the first window after the last answered one is due at its own scheduled time plus the goal deadline. */
export function lateLoop(s: LateSubject, lastAnswered: string | null, nowMs: number, p: LatePolicy): LateLoop | null {
  if (s.cadenceMs === null || s.cadenceMs < p.cadenceFloorMinutes * aMinute) return null;
  const due = Date.parse(lastAnswered ?? s.registeredAt) + s.cadenceMs;
  const lateMs = nowMs - due - s.goalDeadlineMin * aMinute;
  if (!Number.isFinite(due) || lateMs <= 0) return null;
  return { graphId: s.graphId, due: new Date(due).toISOString(), lateMin: Math.round(lateMs / aMinute), missedPeriod: lateMs >= s.cadenceMs };
}

/** done · memo-skipped · exception answer a window (an exception has its own health episode) — stale-skipped does not. */
export function readLateness(db: Database, subjects: readonly LateSubject[], now: Date, p: LatePolicy): Lateness {
  const last = db.query<{ w: string | null }, [string]>("SELECT MAX(window) AS w FROM graph_trigger_fires WHERE graph_id = ? AND status IN ('done', 'memo-skipped', 'exception')");
  const late = subjects.flatMap(s => { const l = lateLoop(s, last.get(s.graphId)?.w ?? null, now.getTime(), p); return l ? [l] : []; }).sort((a, b) => b.lateMin - a.lateMin);
  const sinceMin = 60; // Source: 내부 문서 `ELAN-ORGANS` §18 — the counts read as «per hour»
  const n = db.query<{ skipped: number | null; done: number | null }, [string]>(
    "SELECT SUM(status = 'stale-skipped') AS skipped, SUM(status = 'done') AS done FROM graph_trigger_fires WHERE window > ?").get(new Date(now.getTime() - sinceMin * aMinute).toISOString());
  return { late, ...(p.stretch ? { stretched: readStretched(db, subjects.map(s => s.graphId), now, p.stretch), stretchHours: p.stretch.hours } : {}), skipped: n?.skipped ?? 0, done: n?.done ?? 0, sinceMin };
}

/** Pure: the incident text · null = clear. An open incident stays open until few loops are late and none missed a period. */
export function lateIncident(l: Lateness, p: LatePolicy, open: boolean): string | null {
  const missed = l.late.filter(x => x.missedPeriod).length;
  const slow = l.stretched ?? [];
  if (!missed && l.late.length < (open ? p.clearBelow : p.openAt) && slow.length < (p.stretch ? (open ? p.stretch.clearBelow : p.stretch.openAt) : Infinity)) return null;
  const top = l.late.slice(0, 5).map(x => `${x.graphId} ${x.lateMin}분`).join(' · ');
  return `[trigger-lateness] 제때 못 돈 루프 ${l.late.length}개 (한 주기를 통째로 거른 것 ${missed}개) · 최근 ${l.sinceMin}분에 끝난 몫 ${l.done} · 건너뛴 몫 ${l.skipped}. 가장 늦은 것: ${top}. 기한은 원래 예약 시각부터 잰다.`
    + (slow.length ? ` 최근 ${l.stretchHours}시간에 정한 간격보다 크게 드물게 돈 루프 ${slow.length}개: ` + slow.slice(0, 5).map(s =>
      `${s.graphId} 정한 ${s.everyMin}분 · 실제 ${s.realMin === null ? '한 번도 안 돎' : s.realMin + '분'}${s.runMin === null ? '' : ` · 한 번 ${s.runMin}분`}`).join(' · ') + '.' : '');
}

const minutes = (ms: number): number => Math.round(ms / aMinute * 10) / 10; // one decimal
/** Median minutes of the last finished runs · null = it never finished one. */
export function medianRunMin(db: Database, graphId: string, lastRuns: number): number | null {
  const ms = db.query<{ s: string; e: string }, [string, number]>('SELECT started_at AS s, ended_at AS e FROM graph_trigger_launches WHERE graph_id = ? AND ended_at IS NOT NULL ORDER BY started_at DESC LIMIT ?')
    .all(graphId, lastRuns).map(r => Date.parse(r.e) - Date.parse(r.s)).sort((a, b) => a - b);
  return ms.length ? minutes(ms[Math.floor(ms.length / 2)]!) : null;
}

/** TRIGGER-CADENCE-FITS: loops of any clock that answered fewer than 1/ratio of their windows, the most stretched first. */
export function readStretched(db: Database, graphIds: readonly string[], now: Date, p: StretchPolicy): StretchedLoop[] {
  const ids = new Set(graphIds);
  const span = p.hours * 60 * aMinute;
  return db.query<{ id: string; due: number; ran: number; first: string }, [string]>(`SELECT graph_id AS id, COUNT(DISTINCT window) AS due, MIN(window) AS first,
    COUNT(DISTINCT CASE WHEN status IN ('done', 'memo-skipped', 'exception') THEN window END) AS ran FROM graph_trigger_fires WHERE window > ? GROUP BY graph_id`)
    .all(new Date(now.getTime() - span).toISOString())
    .filter(r => ids.has(r.id) && r.due >= p.minWindows && r.due > p.ratio * r.ran)
    .map(r => { const seen = Math.min(span, now.getTime() - Date.parse(r.first)); // a loop registered inside the span is judged from its first window
      return { graphId: r.id, due: r.due, ran: r.ran, everyMin: minutes(seen / r.due), realMin: r.ran ? minutes(seen / r.ran) : null, runMin: medianRunMin(db, r.id, p.lastRuns) }; })
    .sort((a, b) => b.due / Math.max(b.ran, 0.5) - a.due / Math.max(a.ran, 0.5)); // not-policy: never ran sorts above ran once
}

/** The warning at registration: a clock shorter than `ratio` runs can never be kept once other loops share the slots. */
export function clockTooFast(db: Database, graphId: string, cadenceMs: number | null, p: StretchPolicy): string | null {
  const run = cadenceMs === null ? null : medianRunMin(db, graphId, p.lastRuns);
  return cadenceMs === null || run === null || cadenceMs >= p.ratio * run * aMinute ? null
    : `clock ${minutes(cadenceMs)} min is shorter than ${p.ratio}x its run (${run} min, median of the last ${p.lastRuns}) — slow the clock or shorten the run`;
}
