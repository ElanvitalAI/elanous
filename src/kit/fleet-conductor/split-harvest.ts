// SPLIT-CARRIED-TO-HQ — a body that splits its goal on a host with no way to the board hands the rows back, and HQ writes them.
//
// S: 12-22 five cloud hosts know no HQ (no federation file, no key: by design). 23 kept goals ended «needs a person · board rows not
//    written», their finished split thrown away with the folder.
// A: the rows travel in the goal's envelope. HQ registers them itself and the parent waits for them on the board gate that exists.
// 세 얼굴: 관측 = event split-registered / 판단 근거 = the rows and the door's answer / 수복과 인계 = a refused row → autopsy, reason kept.
import { cellContractOf, splitOf } from './index.js';
import type { EdgeCell } from './core-edge-split.js';

/** One sub-cell as its body would have written it on the board. */
export interface CarriedCell {
  readonly id: string; readonly title: string; readonly done: string; readonly source: string; readonly body: string;
  readonly predecessors: readonly string[]; readonly contract: unknown;
}

const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** The rows a goal's envelope carries, checked: every id is the parent's own child, and names this parent, its files and a complete
 *  contract. null = none carried · `{ error }` = not a split of this goal, nothing is written. */
export function carriedSplit(envelope: unknown, goal: { readonly id: string; readonly version: string; readonly priority: string }, maxCells: number): readonly EdgeCell[] | { readonly error: string } | null {
  const rows = envelope && typeof envelope === 'object' ? (envelope as { split?: unknown }).split : undefined;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  if (rows.length > maxCells) return { error: `${rows.length} cells, at most ${maxCells}` };
  const ids = new Set(rows.map(r => (r as CarriedCell | null)?.id));
  if (ids.size !== rows.length) return { error: 'two cells share an id' };
  const cells: EdgeCell[] = [];
  for (const row of rows as readonly CarriedCell[]) {
    if (!text(row?.id) || !row.id.startsWith(`${goal.id}-`) || !/^[\w.-]+$/u.test(row.id)) return { error: `${String(row?.id)} is not a child of ${goal.id}` };
    if (![row.title, row.done, row.body, row.source].every(text) || splitOf(row)?.parent !== goal.id) return { error: `${row.id} does not name its parent and files` };
    const contract = cellContractOf({ contract: row.contract as never });
    if (!contract) return { error: `${row.id} has no complete contract` };
    const predecessors = Array.isArray(row.predecessors) ? row.predecessors : [];
    if (!predecessors.every(p => ids.has(p) && p !== row.id)) return { error: `${row.id} waits for a cell outside this split` };
    cells.push({ id: row.id, version: goal.version, priority: goal.priority, title: row.title, done: row.done, source: row.source, edge: '', contract, body: row.body, predecessors });
  }
  return cells;
}

/** Write the cells in the order given (a predecessor before the cell that names it). Stops at the first refusal. */
export function registerSplit(cells: readonly EdgeCell[], add: (cell: EdgeCell) => 'added' | 'exists' | false): { added: string[]; exists: string[]; refused: string | null } {
  const added: string[] = [], exists: string[] = [];
  for (const cell of cells) {
    let r: 'added' | 'exists' | false = false;
    try { r = add(cell); } catch { r = false; }
    if (!r) return { added, exists, refused: cell.id };
    (r === 'added' ? added : exists).push(cell.id);
  }
  return { added, exists, refused: null };
}
