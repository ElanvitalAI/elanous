// REST-CATCH-UP: goals that ended before HQ read the scenes of a head (head-says.ts) get the same road once. DIRECTOR puts `rest-catch-up.json` beside the
// ledger: the goal, the head that was read and the `REST:` line that came of it. Each harvest takes a few, and the file goes when it is empty.
// 세 얼굴: 관측 = event rest-catch-up / 판단 근거 = the reason a row is passed over / 수복과 인계 = the row stays in the file until it was taken in
import { firstCellOf, openPieceId } from './split-harvest.js';

export interface CatchUpRow { readonly id: string; readonly head: string; readonly rest: string }
export const CATCH_UP_FILE = 'rest-catch-up.json', CATCH_UP_A_ROUND = 10; // not-policy: DIRECTOR 12-30, for one list that ends

interface Goal { readonly status: string; readonly rest?: string; readonly restRegistered?: string; readonly ship?: { readonly head?: string | null } }
const LIVE_CELL = new Set(['yellow', 'red']), LIVE_GOAL = new Set(['routed', 'written', 'verified', 'placed', 'ship']);

/** Why a row gets no cell now, or null. What has a next body already is not asked for twice. */
export function passedOver(row: CatchUpRow, goals: Readonly<Record<string, Goal>>, cells: ReadonlyMap<string, string>): string | null {
  const g = goals[row.id];
  if (!g) return 'the goal is not in the ledger';
  if (g.status !== 'done') return `the goal is ${g.status} again`;
  if (g.ship?.head !== row.head) return 'the goal ended with another head';
  if (g.rest || g.restRegistered) return 'its rest is named already';
  const open = openPieceId(firstCellOf(row.id, x => !!goals[x] || cells.has(x))), mine = (id: string): boolean => id !== row.id && (id === open || id.startsWith(`${row.id}-REST-`));
  const next = [...cells].find(([id, s]) => mine(id) && LIVE_CELL.has(s))?.[0] ?? Object.entries(goals).find(([id, x]) => mine(id) && LIVE_GOAL.has(x.status))?.[0];
  return next ? `${next} goes on with it` : null;
}

/** At most `max` goals take their rest; rows that are passed over do not count. The rest of the list waits for the next round. */
export function catchUp(rows: readonly CatchUpRow[], goals: Record<string, Goal>, cells: ReadonlyMap<string, string>, max = CATCH_UP_A_ROUND): { readonly taken: string[]; readonly passed: { readonly id: string; readonly why: string }[]; readonly left: CatchUpRow[] } {
  const taken: string[] = [], passed: { id: string; why: string }[] = [];
  let at = 0;
  for (; at < rows.length && taken.length < max; at++) {
    const row = rows[at]!, why = passedOver(row, goals, cells);
    if (why) { passed.push({ id: row.id, why }); continue; }
    (goals[row.id] as { rest?: string }).rest = row.rest; taken.push(row.id);
  }
  return { taken, passed, left: rows.slice(at) };
}
