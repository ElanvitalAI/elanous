import { createHash } from 'node:crypto';
import { parseGoalContract } from './index.js';

export interface CopiedRow { readonly field: 'edge' | 'event' | 'claim'; readonly text: string; readonly cells: readonly string[] }
const COPIES = 3; // not-policy: two cells may share a case; a third copy is a template that was not filled in

const rowText = (id: string, raw: string): string => raw.replaceAll(id, '<cell>').replace(/\s+/gu, ' ').trim();

/** BULK-CONTRACT-COPIED-ROW-NOTICE: the same edge, event or claim in three or more cells of one batch. The cell's own id does not make
 *  a row its own, so it is read as `<cell>`. The reserved C0 row of a new sim device and the shared `stop` lines of a contract are limits,
 *  not cases, and are not read. */
export function copiedRows(cells: readonly { readonly id: string; readonly contract?: unknown }[]): CopiedRow[] {
  const found = new Map<string, { field: CopiedRow['field']; text: string; cells: Set<string> }>();
  for (const cell of cells) {
    const c = parseGoalContract(cell.contract);
    if ('error' in c) continue;
    const rows: [CopiedRow['field'], string][] = [...c.value.edges.map((r): [CopiedRow['field'], string] => ['edge', r.case]),
      ...(c.value.universe ?? []).map((r): [CopiedRow['field'], string] => ['event', r.event]),
      ...c.value.core.filter(r => !(r.id === 'C0' && r.proof.ref.endsWith('/BUILD-SIM-DEVICE'))).map((r): [CopiedRow['field'], string] => ['claim', r.claim])];
    for (const [field, raw] of rows) {
      const text = rowText(cell.id, raw);
      const key = JSON.stringify([field, text.toLowerCase()]);
      const at = found.get(key) ?? { field, text, cells: new Set<string>() };
      at.cells.add(cell.id);
      found.set(key, at);
    }
  }
  return [...found.values()].filter(r => r.cells.size >= COPIES).map(r => ({ ...r, cells: [...r.cells] }));
}

export const copiedRowLine = (r: CopiedRow): string =>
  `The same ${r.field} is in ${r.cells.length} cells, so it cannot prove any one of them: «${r.text}» · ${r.cells.slice(0, 5).join(', ')}${r.cells.length > 5 ? ', …' : ''} · give each cell its own ${r.field}`;

/** The rows a maker writes from the cell's own words. They name the cell, but nobody has thought about its edge yet: see `drafted` below. */
const LEADS = ['The change is taken out again:', 'The shipped path is used after the change:', 'The repair is taken out and the finding comes back:',
  'The next four-hour sweep reads main again for:', 'The repair is taken out and this failure comes back:', 'The shipped path meets the state that ',
  'The check that failed runs on main after the repair:', 'The change of PR #', 'The shipped path runs on current main where PR #',
  'The change of unit ', 'The captain reads what unit '] as const;
export const draftRows = (subject: string): { edge: string; event: string } => {
  const about = subject.replace(/\s+/gu, ' ').trim().slice(0, 300); // not-policy: length of one contract row
  return { edge: `${LEADS[0]} ${about}`, event: `${LEADS[1]} ${about}` };
};

type Cell = { readonly id: string; readonly contract?: unknown };
/** `copied`: this cell shares a row with two or more others. `empty`: no readable contract, no edge or no event. `drafted`: a maker's
 *  row. `own`: the rest. Before work starts, `copied` and `empty` go to the writer of rows (see `rowsGoalKey`). */
export interface ContractRowsState { readonly state: 'own' | 'drafted' | 'copied' | 'empty'; readonly rows: readonly CopiedRow[] }
/** The one rule for «are these rows of this cell?». Pass `copies` (from `copiedRows(board)`) when many cells of one board are asked. */
export function contractRowsState(cell: Cell, board: readonly Cell[], copies = copiedRows([...board.filter(c => c.id !== cell.id), cell])): ContractRowsState {
  const c = parseGoalContract(cell.contract);
  if ('error' in c || !c.value.edges.length && !c.value.fault_without_edge || !c.value.universe?.length) return { state: 'empty', rows: [] };
  const rows = copies.filter(r => r.field !== 'claim' && r.cells.includes(cell.id));
  if (rows.length) return { state: 'copied', rows };
  if (c.value.red_test) return { state: 'own', rows: [] };
  const texts = [...c.value.edges.map(r => r.case), ...c.value.universe.map(r => r.event)];
  return { state: texts.some(t => LEADS.some(lead => t.startsWith(lead))) ? 'drafted' : 'own', rows: [] };
}

/** COPIED-EDGE-IS-A-FOLLOW-UP (CEO 12-25: enough scenes are accepted, a hole at the edge becomes a follow-up, only what is critical refuses).
 *  The edges and events of this cell that three cells share, by row id. They prove nothing about it and ask nothing of it. */
export function copiedRowIds(cell: Cell, copies: readonly CopiedRow[]): ReadonlySet<string> {
  const c = parseGoalContract(cell.contract), ids = new Set<string>();
  if ('error' in c) return ids;
  const shared = new Set(copies.filter(r => r.cells.includes(cell.id)).map(r => `${r.field} ${r.text.toLowerCase()}`));
  for (const r of c.value.edges) if (shared.has(`edge ${rowText(cell.id, r.case).toLowerCase()}`)) ids.add(r.id);
  for (const r of c.value.universe ?? []) if (shared.has(`event ${rowText(cell.id, r.event).toLowerCase()}`)) ids.add(r.id);
  return ids;
}
/** A promise about money, secrets, permissions or deletion needs edges of its own before anybody signs it. */
const guarded = (cell: Cell): boolean => {
  const c = parseGoalContract(cell.contract);
  return 'error' in c || c.value.core.some(r => r.security4 !== 'none');
};

/** JUDGE-COPIED-ROWS-NOT-SIGNED: an edge or event that three cells share says nothing about this one, so its proof is no proof here. */
export class CopiedRowsRefused extends Error {}
export const copiedRowsWhy = (cell: Cell | null | undefined, board: readonly Cell[], copies = copiedRows(board)): string | null => {
  const row = cell?.contract && guarded(cell) ? contractRowsState(cell, board, copies).rows[0] : undefined;
  return row ? `Contract rows are not this cell's own. ${copiedRowLine(row)}` : null;
};
export function refuseCopiedRowsAt(id: string, board: readonly Cell[]): void {
  const why = copiedRowsWhy(board.find(c => c.id === id), board);
  if (why) throw new CopiedRowsRefused(why);
}

/** One request for new rows per cell and contract: a second ask for the same contract is the same work, a changed contract is new work. */
export const rowsGoalKey = (cell: Cell): string =>
  `rows-${cell.id}-${createHash('sha256').update(JSON.stringify(cell.contract ?? null)).digest('hex').slice(0, 12)}`;
