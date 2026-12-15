/**
 * LAND-FINISHER-CONCURRENCY-KNOB ① (OP 12-15 02:3x «KPI 먼저») — the two numbers a finisher cap change is read against.
 *
 * S: 12-15 02:21 KST the finisher's knob (land.finisher.concurrency · #46446) had a door but nothing measured what a cap did: the
 *    finisher book only keeps jobs that ran, so «6 jobs an hour» and «3 refreshes a batch turned away by the cap» were only
 *    visible by reading each desk receipt by hand.
 * A: per harvested batch, one row {at · done · busy · refreshBusy} in <stateRoot>/land-graph/finisher-kpi.jsonl (done = a candidate
 *    the batch acted on · busy = a candidate a cap turned away) · the land tick reports the window's per-hour values in its tick
 *    file (`finisherKpi`): finisher_batch_done_per_h · refresh_busy_skips. No batch in the window = null (unmeasured, never 0).
 * 세 얼굴: 관측 = finisher-kpi.jsonl ⊕ last-tick.json finisherKpi / 판단 근거 = the window over land-finisher.yaml kpi.window_min /
 *   수복과 인계 = refresh_busy_skips > 0 with done flat → raise land.finisher.resolve or .concurrency (`eln elan knob set`).
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { FinishOutcome } from './finisher.js';

export const KPI_DONE = 'finisher_batch_done_per_h';
export const KPI_BUSY = 'refresh_busy_skips';
export interface BatchKpiRow { at: string; done: number; busy: number; refreshBusy: number }
export type FinisherKpi = Record<typeof KPI_DONE | typeof KPI_BUSY, number | null>;

export const finisherKpiPath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'finisher-kpi.jsonl');
/** A cap turned this candidate away (the batch ran out of room — not an author, a host or a moved head). */
const CAP_BUSY = /^(?:finisher \d+\/\d+ (?:running|resolving)|(?:refresh|autofix) cap this tick)/;
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Pure: one harvested batch → its KPI row (a cached re-report is not work this batch did). */
export function batchKpiOf(outcomes: readonly FinishOutcome[], at: string): BatchKpiRow {
  let done = 0; let busy = 0; let refreshBusy = 0;
  for (const o of outcomes) {
    if (o.cached) continue;
    if (o.state === 'busy' && CAP_BUSY.test(o.why)) { busy++; if (o.kind === 'refresh' || o.kind === 'rebuild') refreshBusy++; continue; }
    if (o.state === 'busy' || o.state === 'author-active' || o.state === 'would-run') continue;
    done++;
  }
  return { at, done, busy, refreshBusy };
}

export function appendBatchKpi(stateRoot: string, row: BatchKpiRow): void {
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
  appendFileSync(finisherKpiPath(stateRoot), `${JSON.stringify(row)}\n`);
}

export function readBatchKpi(stateRoot: string): BatchKpiRow[] {
  try {
    return readFileSync(finisherKpiPath(stateRoot), 'utf8').split('\n').filter(Boolean).flatMap(l => {
      try { const r = JSON.parse(l) as BatchKpiRow; return typeof r.at === 'string' && isCount(r.done) && isCount(r.busy) ? [r] : []; } catch { return []; }
    });
  } catch { return []; }
}

/** Pure: the two KPIs per hour over the window ending at `nowMs` · no batch in the window = null (unmeasured). */
export function kpiOf(rows: readonly BatchKpiRow[], nowMs: number, windowMin: number): FinisherKpi {
  const from = nowMs - windowMin * 60_000;
  const inWin = rows.filter(r => { const t = Date.parse(r.at); return t > from && t <= nowMs; });
  if (!inWin.length) return { [KPI_DONE]: null, [KPI_BUSY]: null };
  const perHour = (n: number) => Math.round((n * 60 / windowMin) * 10) / 10;
  return { [KPI_DONE]: perHour(inWin.reduce((s, r) => s + r.done, 0)), [KPI_BUSY]: perHour(inWin.reduce((s, r) => s + (isCount(r.refreshBusy) ? r.refreshBusy : 0), 0)) };
}

/** land-finisher.yaml kpi.window_min (a malformed / missing value throws — the caller reports no KPI, never a guessed window). */
export function kpiWindowMin(): number {
  const y = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/land-finisher.yaml'), 'utf8')) as { kpi?: { window_min?: unknown } } | null;
  const w = y?.kpi?.window_min;
  if (!isCount(w) || w < 1) throw new Error('land-finisher.yaml: kpi.window_min must be a positive integer');
  return w;
}

/** Live (the land tick, right after it harvests a batch): record the batch row · return the window's KPIs. */
export function recordFinisherKpi(stateRoot: string, harvested: readonly FinishOutcome[] | null, now: Date): FinisherKpi {
  if (harvested) appendBatchKpi(stateRoot, batchKpiOf(harvested, now.toISOString()));
  return kpiOf(readBatchKpi(stateRoot), now.getTime(), kpiWindowMin());
}
