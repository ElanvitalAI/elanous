// Its own file: a door that only opens a cell must not load the council (top-level await there breaks a `require` in the build).
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { addItem, listChecklist, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { liveWorkingVersion } from '../../release-loop/working-version.js';

export function register(root: string, cell: ChecklistAddInput) {
  if (root !== elanousStateRoot()) throw Error('Flow board instance mismatch');
  const version = liveWorkingVersion().version;
  if (!listChecklist(version).items.some(i => i.id === cell.id)) addItem(version, { ...cell, origin: cell.origin });
}
