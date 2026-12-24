// MEASURE-COUNTS-AS-ROSTER. S: most goals asked for by hand measure board cells (is it green, does its scene bite). C: counted as «asks» they
// would share 30 % of the new work while the roster waits, though they are the roster's own work; and the grid and the hand tool each kept a
// list of their own of what is being measured. Q: who says a goal measures the roster, and who has which cell? A: the board says the first
// (not the asker), and the conductor's ledger the second. Observation: the `measure-share` event and the refusal that names the holder.
// Decision: board.measure_share. Recovery: a cell is free again when the goal that has it ends.
export interface Measures { readonly cells: readonly string[]; readonly board: string; /** every cell is on this board and not green yet */ readonly roster: boolean; readonly why: string; /** false = every cell is green already */ readonly left: boolean }
interface Item { readonly id: string; readonly status?: string | null }

const CELL = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
export const cellNames = (text: string): string[] | null => {
  const names = [...new Set(text.split(',').map(x => x.trim()).filter(Boolean))];
  return names.length && names.every(n => CELL.test(n)) ? names : null;
};
export function measuresOn(cells: readonly string[], board: string, items: readonly Item[]): Measures {
  const at = new Map(items.map(x => [x.id, x.status]));
  const gone = cells.filter(c => !at.has(c)), met = cells.filter(c => ['green', 'done'].includes(at.get(c) ?? ''));
  return { cells, board, roster: !gone.length && !met.length, why: gone.length ? `not on board ${board}: ${gone.join(', ')}` : met.length ? `already green on board ${board}: ${met.join(', ')}` : `open on board ${board}`, left: met.length < cells.length };
}
/** The board of the version under work, read the way `eln release checklist list` reads it. */
export async function liveMeasures(cells: readonly string[]): Promise<Measures | { refused: string }> {
  try {
    const [{ fleetBoards }, { readRemoteChecklist }, { listChecklist }] = await Promise.all([import('./release-line.js'), import('../../cli/release-checklist-remote.js'), import('../../release-loop/checklist.js')]);
    const board = fleetBoards(0)[0];
    if (!board) return { refused: 'no board is under work' };
    return measuresOn(cells, board, (await readRemoteChecklist(board) ?? listChecklist(board)).items);
  } catch (e) { return { refused: `the board could not be read, ask again: ${String(e).slice(0, 200)}` }; }
}

/** The boards of this pass, read already, the one under work first (the cut moves cells there): what a waiting goal measures is looked at again
 *  just before its place. A board that could not be read changes nothing. The goals whose cells are all green come back: nothing is left to measure. */
export function readAgain<G extends { readonly status: string; terms?: { readonly measures?: Measures } }>(goals: Iterable<G>, boards: readonly { readonly v: string; readonly items: unknown }[]): G[] {
  const over: G[] = [], [board] = boards;
  for (const g of goals) {
    const m = g.terms?.measures, items = m && g.status === 'verified' ? board?.items : null;
    if (!m || !Array.isArray(items)) continue;
    const now = measuresOn(m.cells, board!.v, items as Item[]);
    g.terms = { ...g.terms, measures: now };
    if (now.left === false) over.push(g);
  }
  return over;
}

const LIVE = new Set(['routed', 'written', 'verified', 'placed', 'autopsy', 'ship']);
interface Has { readonly goals: Readonly<Record<string, { readonly id: string; readonly status: string; readonly askRunId?: string; readonly terms?: { readonly measures?: Measures } }>>;
  /** chunks of the grid (CONDUCTOR-LENDS-A-CHUNK): cell → its piece */ readonly chunks?: Readonly<Record<string, { readonly batch: string; readonly goals: Readonly<Record<string, string>>; readonly end?: unknown }>> }
/** cell → who measures it now: an asked goal or a chunk of the grid. The one list both sides look at. */
export function measuredNow(l: Has): Map<string, string> {
  const out = new Map<string, string>();
  for (const g of Object.values(l.goals)) if (LIVE.has(g.status)) for (const c of g.terms?.measures?.cells ?? []) out.set(c, g.askRunId ?? g.id);
  for (const r of Object.values(l.chunks ?? {})) if (!r.end) for (const c of Object.keys(r.goals)) out.set(c, `grid chunk ${r.batch}`);
  return out;
}
export function measuredElsewhere(l: Has, m: Measures | undefined): string | null {
  const now = m ? measuredNow(l) : null, held = m?.cells.filter(c => now!.has(c)) ?? [];
  return held.length ? `measured already: ${held.map(c => `${c} by ${now!.get(c)}`).join(', ')}` : null;
}
export const measuresRoster = (g: { readonly askRunId?: string; readonly terms?: { readonly measures?: Measures } }): boolean => !!g.askRunId && !!g.terms?.measures?.roster;
