// kit/work-pull/predecessors — WORK-PULL-CROSS-VERSION-PREDECESSOR: shared predecessor gate for
// detectSupplyHoles, readyCells, and poolCandidates.
// Checks the current board's statusById first; when a predecessor lives on another release version
// (e.g. a 0.3.38-0.4.1 cell already green/done while its dependent sits on 0.4.2+), falls back to
// externalStatusById (cross-version ledger statuses). Still-open (yellow/red) or unknown predecessors
// remain blocked (fail-closed).
import type { BoardCell } from '../../steward/space/work-next.js';

const isPredecessorDoneStatus = (status: string | undefined): boolean =>
  status === 'green' || status === 'done';

/** True when every predecessor is green/done on this board or green/done on another version board. */
export function predecessorsSatisfied(
  cell: Pick<BoardCell, 'predecessors'>,
  statusById: ReadonlyMap<string, string>,
  externalStatusById?: ReadonlyMap<string, string>,
): boolean {
  return (cell.predecessors ?? []).every((id) => {
    const local = statusById.get(id);
    if (local !== undefined) return isPredecessorDoneStatus(local);
    return isPredecessorDoneStatus(externalStatusById?.get(id));
  });
}
