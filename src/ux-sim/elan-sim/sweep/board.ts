// ELAN-SIM-FED-SWEEP — the live board port: the same door the missing-organ cells use (release-loop addItem on the live working
// version · crossVersionStatusMap for «already there» across versions). Loaded only by the live node / CLI (tests pass a fake).
import { addItem } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import { liveWorkingVersion } from '../../../release-loop/working-version.js';
import type { CellBoard } from './findings.js';

export function liveBoard(): CellBoard {
  const known = crossVersionStatusMap();
  return {
    has: id => known.has(id),
    add: cell => { addItem(liveWorkingVersion().version, cell); known.set(cell.id, 'yellow'); },
  };
}

/** Board status of the cells the patrol made (the conversion KPI: found → cell → fixed). */
export function cellStatuses(ids: readonly string[]): Record<string, string | null> {
  const m = crossVersionStatusMap();
  return Object.fromEntries(ids.map(id => [id, m.get(id) ?? null]));
}
