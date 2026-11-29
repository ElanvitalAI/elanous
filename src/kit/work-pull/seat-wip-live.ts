// kit/work-pull/seat-wip-live — BLOCK-CHURN-AT-DOOR ② live wiring: what a hand already holds, as `eln work block` sees it
// (kit/work-pull/seat-wip blockWipRefusal reads it). The same reads `eln work next` makes (one WorkNextContext) ⊕ the hand's
// unanswered blocks on every board (cell-blocks.jsonl through the one block view).
// 세 얼굴: 관측 = the refusal line (exit 2) · 판단 근거 = board ⊕ PR ⊕ block-ledger facts · 수복과 인계 = every read fails open
// (an unreadable fact holds nothing — the block stands as before).
import { openBlocksAllBoards } from '../../fed-state/block-clock.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { cellBlocksPath, readCellBlockRows } from '../../steward/space/cell-block.js';
import type { BoardCell } from '../../steward/space/work-next.js';
import { liveWorkNextContext } from './board-walk-live.js';
import { liveWriter } from './index.js';
import { canonSeat, type SeatWip } from './seat-wip.js';

type WorkNextCli = typeof import('../../steward/space/work-next-cli.js');
// work-next-cli imports this module — read it at call time.
const cli = (): WorkNextCli => require('../../steward/space/work-next-cli.js') as WorkNextCli;

/** What `seat` holds on `version` (other active cells · own-PR cells) ⊕ its unanswered blocks on every board, the block
 *  on `cellId` excluded. */
export function liveSeatWip(seatRaw: string, cellId: string, version: string, now: number = Date.now()): SeatWip {
  const seat = canonSeat(seatRaw);
  const ctx = liveWorkNextContext(now);
  const deps = cli().liveWorkNextDeps(seat, { version, ctx });
  const waits = (c: BoardCell): boolean => { try { return !!deps.waitOf?.(c); } catch { return false; } };
  let cells: readonly BoardCell[] = [];
  try { cells = deps.cells(); } catch { cells = []; }
  const holder = (c: BoardCell): string => {
    const ws = c.writer?.seat?.trim().toUpperCase();
    const activityMs = ws ? deps.lastActiveMs(ws) : undefined;
    const w = ws ? liveWriter(c, { nowMs: now, ...(activityMs !== undefined ? { activityMs } : {}) }, ctx.pull.policy) : undefined;
    return w ? canonSeat(w) : canonSeat((c.owner ?? '').split('/')[0] || '-');
  };
  // IDLE-WITH-WORK-CLAIM-FOR — an open wait park on a cell the hand still holds is a wait (the same rule as `eln work next`).
  const parked = (c: BoardCell): boolean => { try { return deps.blockOf?.(c) === 'blocked'; } catch { return false; } };
  const heldActive = cells.filter((c) => c.status === 'yellow' && c.id !== cellId && holder(c) === seat && !waits(c) && !parked(c)).map((c) => c.id);
  let prCells: SeatWip['prCells'] = [];
  try { prCells = deps.ownPrCells?.() ?? []; } catch { prCells = []; }
  const byId = new Map(cells.map((c) => [c.id, c]));
  const activePrCells = prCells.filter((o) => { const c = byId.get(o.cell); return !!c && !waits(c); }).map((o) => o.cell);
  let openBlocksByMe = 0;
  try {
    for (const b of openBlocksAllBoards(readCellBlockRows(cellBlocksPath(effectiveInstanceRoot())))) {
      if (canonSeat(b.by) !== seat || (b.version === version && b.cell === cellId) || (b as { park?: boolean }).park) continue; // a wait park is not a block return
      const cell = ctx.cells(b.version).find((c) => c.id === b.cell) ?? { id: b.cell };
      if (ctx.blocks(b.version).stateOf(cell, seat, now) === 'blocked') openBlocksByMe += 1;
    }
  } catch { /* unreadable ledger → no open blocks counted */ }
  return { heldActive, prCells, activePrCells, openBlocksByMe };
}
