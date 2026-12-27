// FLEET-SKIP-CLAIMED-CELLS — the live `busyOf` a hand's `eln work next` reads (src/steward/space/work-next-cli.ts wires it).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { authorOfBranch } from '../../steward/space/model.js';
import type { BoardCell } from '../../steward/space/work-next.js';
import type { WorkNextContext } from '../work-pull/board-walk-live.js';
import { cellBusyWhy, conductorGoalsInFlight, holdingPr, loadCellBusyPolicy, openPrCellMap, type CellBusyFacts, type CellBusyPolicy } from './index.js';
import { liveCellLeases } from './leases-live.js';
import { readLargeJson } from '../large-json.js';


/**
 * FLEET-SKIP-CLAIMED-CELLS — `busyOf` for a hand's pull: another seat's live claim (the board's claim ledger rows) · an open PR of
 * another seat naming the cell (title head `[seat] CELL` · `(CELL)` · body `칸:` · the cell's `pr:N` evidence) · the fleet
 * conductor's goal in flight for it (its ledger — 12-13 audit «work next 가 지휘자 원장 안 봄»). Every source is read once per
 * pull. An unreadable PR list blocks the pull; other unreadable sources still fail open. Absent policy = undefined (no check).
 */
export function liveBusyOf(seat: string, version: string, nowMs: number, ctx: WorkNextContext, stateRoot?: string): ((cell: BoardCell, caller: string) => string | null) | undefined {
  let policy: CellBusyPolicy;
  try { policy = loadCellBusyPolicy(); } catch { return undefined; }
  let facts: CellBusyFacts | undefined;
  let conductor: Map<string, string> | undefined;
  const factsOf = (): CellBusyFacts => {
    if (facts) return facts;
    let claims: CellBusyFacts['claims'];
    try { claims = ctx.claims?.(version); } catch { claims = undefined; }
    const leases = liveCellLeases(stateRoot ?? effectiveInstanceRoot(), nowMs);
    let openByCell: Map<string, number[]> | undefined;
    let openNumbers: Set<number> | undefined;
    try {
      const known = ctx.knownSeats();
      const others = ctx.openPrs().filter((pr) => holdingPr({ ...pr, state: 'OPEN' }, nowMs, policy) && authorOfBranch(pr.branch, known) !== seat);
      openByCell = openPrCellMap(others);
      openNumbers = new Set(others.map((pr) => pr.number));
    } catch { openByCell = undefined; openNumbers = undefined; }
    facts = { nowMs, ...(claims ? { claims } : {}), ...(openByCell ? { openByCell } : {}), ...(openNumbers ? { openNumbers } : {}), leases };
    return facts;
  };
  const conductorRows = (): Map<string, string> => {
    if (conductor) return conductor;
    try {
      const file = join(stateRoot ?? effectiveInstanceRoot(), 'loop-agents', 'fleet-conductor', 'ledger.json');
      conductor = existsSync(file) ? conductorGoalsInFlight(readLargeJson(file), version) : new Map();
    } catch { conductor = new Map(); }
    return conductor;
  };
  return (cell, caller) => {
    if (!factsOf().openByCell) return 'PR status unknown';
    if (policy.exemptCells?.test(cell.id)) return null;
    return cellBusyWhy({ id: cell.id, version, owner: cell.owner ?? null, evidence: cell.evidence ?? null }, factsOf(), policy, caller)
      ?? conductorRows().get(cell.id) ?? null;
  };
}
