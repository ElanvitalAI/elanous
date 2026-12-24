// COUNCIL-ROOM-VIEW C1 — the speech ledger. One row = one coordinator's utterance at a meeting: speaker · evidence metrics ·
// prescription · target owner · time. The room view and the readable minutes are generated from these rows and nothing else.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface CouncilMetric { readonly name: string; readonly value: number; readonly unit?: string }

export interface CouncilRow {
  readonly speaker: string;
  /** ISO time of the utterance */
  readonly at: string;
  readonly metrics: readonly CouncilMetric[];
  readonly prescription: string;
  /** who the prescription is addressed to */
  readonly owner: string;
  /** the stage (red cell on the terrain map) the speaker is pointing at */
  readonly stage: string;
}

export function appendCouncilRow(path: string, row: CouncilRow): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(row)}\n`);
}

const isRow = (v: unknown): v is CouncilRow => {
  const r = v as Partial<CouncilRow> | null;
  return !!r && typeof r === 'object' && typeof r.speaker === 'string' && typeof r.at === 'string' && typeof r.prescription === 'string'
    && typeof r.owner === 'string' && typeof r.stage === 'string' && Array.isArray(r.metrics)
    && r.metrics.every(m => !!m && typeof m.name === 'string' && typeof m.value === 'number');
};

/** Rows in ledger order. A missing file is an empty ledger; a torn or foreign line is skipped, never repaired or invented. */
export function readCouncilRows(path: string): CouncilRow[] {
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return text.split('\n').flatMap(line => {
    try {
      const row: unknown = JSON.parse(line);
      if (row && typeof row === 'object' && typeof (row as Partial<CouncilRow>).speaker !== 'string') {
        const unnamed = { ...row, speaker: '' };
        return isRow(unnamed) ? [unnamed] : [];
      }
      return isRow(row) ? [row] : [];
    } catch { return []; }
  });
}
