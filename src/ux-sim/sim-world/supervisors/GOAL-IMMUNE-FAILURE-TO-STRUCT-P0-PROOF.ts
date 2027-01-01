import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, promoteRepeatFailures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

/** Synthetic repeats enter the real inbox ledger; the promoter is the real sweep step (board write injected). */
export function repeatToStructureProof() {
  const root = mkdtempSync(join(tmpdir(), 'immune-repeat-'));
  try {
    const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
    const cells: Array<{ id: string; priority?: string; owner?: string }> = [];
    const register = (_v: string, cell: { id: string; priority?: string; owner?: string }) => { cells.push(cell); };
    const hit = (line: string, n: number) => { let id = ''; for (let i = 0; i < n; i++) id = recordFailure(line, { ref: 'sim-target', kind: 'test' }, root, 1 + i); return id; };
    const below = hit('flaky: below threshold', min - 1);
    const repeated = hit('flaky: same thing again', min);
    const first = promoteRepeatFailures(root, 10, register);
    const second = promoteRepeatFailures(root, 11, register); // idempotent re-sweep
    const rows = failures(root);
    const row = rows.find(r => r.id === repeated)!;
    return { min, first: first.length, second: second.length, cells: cells.length, p0: cells[0]?.priority === 'P0',
      linked: row.structCell === cells[0]?.id && row.verdict === 'STRUCTURAL' && row.priority === 'P0',
      belowUntouched: rows.find(r => r.id === below)!.structCell === undefined };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

/** A failed board write is recorded without marking the row, so the next sweep retries. */
export function repeatToStructureEdges() {
  const root = mkdtempSync(join(tmpdir(), 'immune-repeat-edge-'));
  try {
    const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
    for (let i = 0; i < min; i++) recordFailure('boom repeated', { ref: 'sim-target', kind: 'test' }, root, i);
    const failed = promoteRepeatFailures(root, 5, () => { throw new Error('board down'); }).length;
    const rows = failures(root);
    const error = rows[0]?.error;
    const unmarked = rows.length === 1 && !rows[0]?.structCell;
    const retried = promoteRepeatFailures(root, 6, () => {}).length;
    // a row already carrying a structural cell is skipped even when its count keeps climbing
    recordFailure('boom repeated', { ref: 'sim-target', kind: 'test' }, root, 7);
    const again = promoteRepeatFailures(root, 8, () => {}).length;
    return { failed, error, unmarked, retried, again };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-FAILURE-TO-STRUCT-P0-PROOF',
  title: 'A repeating failure raises exactly one structural P0 cell; below-threshold and failed board writes do not',
  async run(ctx) {
    const a = repeatToStructureProof(), b = repeatToStructureEdges();
    ctx.recorder.event('immune.repeat-to-struct', { ...a, ...b });
    return a.first === 1 && a.second === 0 && a.cells === 1 && a.p0 && a.linked && a.belowUntouched && b.failed === 0 && b.error === 'Error: board down' && b.unmarked && b.retried === 1 && b.again === 0
      ? { ok: true } : { ok: false, reason: 'repeat-to-struct-mismatch', diff: JSON.stringify({ a, b }) };
  },
}];
