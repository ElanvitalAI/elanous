import { createHash } from 'node:crypto';
import { liveRepairConductorFleet } from '../elan-implement/live.js';

/** The conductor owns deduplication and persists the goal under its existing lock. */
export function enqueueUndoMeasurement(stateRoot: string, input: { cell: string; rows: readonly string[] }): boolean {
  const { cell, rows } = input;
  if (!cell.trim() || !rows.length) return false;
  const key = createHash('sha256').update(cell).digest('hex').slice(0, 24);
  const done = `Sealed undo records for each missing row of ${cell} answer the judge`;
  const heading = rows.length === 1 ? `Measure undo records for ${cell}` : `Measure missing undo records for ${cell}`;
  const goal = `UNDO-MEASURE-${key}\n\n# ${heading}\n\nMeasure the missing undo records for board cell ${cell}, rows ${rows.join(', ')}. Read the cell contract and landed product changes; prepare take-out patches for each independent promise and run sim undo-measure on an eligible pool host. Verify the resulting sealed records answer the judge. Do not change the product merely to make the measurement pass.`;
  const result = liveRepairConductorFleet(stateRoot).enqueue({ target: 'conductor', owner: 'judge-butler', cellId: cell, goal, params: { elan: 'judge-undo-measure', done } });
  return result.ok;
}
