import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConsumedRow, Prescription } from '../coord-homeostasis/index.js';
import type { CellBlockRow } from '../../steward/space/cell-block.js';
import type { ChecklistHistory } from '../../release-loop/checklist.js';
import { HOUR_MS, median } from '../kpi/index.js';

const recent = (at: string, now: number) => Date.parse(at) > now - HOUR_MS && Date.parse(at) <= now;

export function prescriptionLatency(opened: readonly Prescription[], consumed: readonly ConsumedRow[], now: number): number | null {
  const starts = new Map(opened.map(row => [row.finding, Date.parse(row.openedAt)]));
  const completed = new Set<string>();
  const delays: number[] = [];
  for (const row of consumed) {
    const start = starts.get(row.finding);
    const end = Date.parse(row.at);
    if (!row.executed || start === undefined || !(start <= end) || completed.has(row.finding)) continue;
    completed.add(row.finding);
    if (recent(row.at, now)) delays.push((end - start) / 60_000);
  }
  return median(delays);
}

export function blockResolveLatency(rows: readonly CellBlockRow[], now: number): number | null {
  const opened = new Map<string, number>();
  const delays: number[] = [];
  for (const row of rows) {
    const key = JSON.stringify([row.version, row.cell]);
    const at = Date.parse(row.at);
    if (!Number.isFinite(at) || at > now) continue;
    if (row.op === 'block') {
      if (row.park) opened.delete(key);
      else if (!opened.has(key)) opened.set(key, at);
      continue;
    }
    const start = opened.get(key);
    if (start === undefined || at < start) continue;
    opened.delete(key);
    if (recent(row.at, now)) delays.push((at - start) / 60_000);
  }
  return median(delays);
}

/** CELL-OWNERSHIP-SPLIT — `offPool` drops incident / mail lane cells from the board supply rate (C3) · `writerClaims` counts a
 *  hand's first writer claim on a coordinator-accountable cell as a claim too (C1: such cells are claimed as writer). Absent =
 *  the pre-split count (owner claims only). */
export interface ReadyClaimsOptions { readonly offPool?: (cellId: string) => boolean; readonly writerClaims?: boolean }

export function readyClaimsPerHour(history: readonly ChecklistHistory[], now: number, opts: ReadyClaimsOptions = {}): number {
  const writerTo = (to: unknown): boolean => !!to && typeof to === 'object' && typeof (to as { seat?: unknown }).seat === 'string' && (to as { seat: string }).seat.length > 0;
  return history.filter(row => recent(row.at, now) && row.from === null && !opts.offPool?.(row.id)
    && ((row.field === 'claim' && typeof row.to === 'string' && row.to.length > 0) || (opts.writerClaims === true && row.field === 'writer' && writerTo(row.to)))).length;
}

export function readPrescriptionLatency(stateRoot: string, now: number): { p50Min: number | null; verified: number; selfHealed: number } | null {
  const read = <T>(file: string): T[] => readFileSync(join(stateRoot, 'coord-homeostasis', file), 'utf8')
    .split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as T);
  try {
    const rows = read<Prescription>('prescriptions.jsonl');
    let consumed: ConsumedRow[];
    try { consumed = read<ConsumedRow>('prescriptions-consumed.jsonl'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; consumed = []; }
    const outcomes = rows.filter(row => recent(row.at, now));
    return { p50Min: prescriptionLatency(rows, consumed, now),
      verified: outcomes.filter(row => row.state === 'verified').length,
      selfHealed: outcomes.filter(row => row.state === 'self-healed').length };
  } catch {
    return null;
  }
}
