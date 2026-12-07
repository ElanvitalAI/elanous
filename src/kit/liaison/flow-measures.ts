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

export function readyClaimsPerHour(history: readonly ChecklistHistory[], now: number): number {
  return history.filter(row => recent(row.at, now) && row.field === 'claim' && row.from === null
    && typeof row.to === 'string' && row.to.length > 0).length;
}

export function readPrescriptionLatency(stateRoot: string, now: number): number | null {
  const read = <T>(file: string): T[] => readFileSync(join(stateRoot, 'coord-homeostasis', file), 'utf8')
    .split('\n').filter(line => line.trim()).map(line => JSON.parse(line) as T);
  try {
    return prescriptionLatency(read('prescriptions.jsonl'), read('prescriptions-consumed.jsonl'), now);
  } catch {
    return null;
  }
}
