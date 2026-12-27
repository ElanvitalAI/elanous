import { FOR_CAPTAINS, type Branch, type CellState, type GreenState, type Step } from './green-command-types.js';

export type PartFact = { readonly measured: boolean; readonly proven: boolean; readonly stale: boolean; readonly greenWithout: boolean };
export type RowFact = { readonly id: string; readonly scene: string; readonly onMain: boolean; readonly prs: readonly number[]; readonly parts: readonly PartFact[]; readonly security4?: string; /** the open pull requests could not be read */ readonly prsUnknown?: true };
export type CellFact = { readonly id: string; readonly status: string; readonly organ: string; readonly guarded: boolean; readonly copied: boolean; readonly rows: readonly RowFact[]; readonly receipt?: boolean; readonly hold?: 'money' | 'customers' | 'real-devices'; /** a row has no list of its parts yet, or its text changed since */ readonly unlisted?: true; readonly judgeSaid?: string };
export type GreenFacts = { readonly main: string; readonly cells: readonly CellFact[]; readonly unavailable: readonly string[] };
export type State = GreenState & { readonly unavailable: readonly string[] };
const GUARD = /DEVICE|BYOK|SECRET|CREDENTIAL|TOKEN|PAID|MONEY|BILL|PRICE|COST|CREDIT|CUSTOMER|DELETE|RETENTION|LOGIN|HIGGSFIELD|OAUTH|KEY/iu;
/** The stage of a cell is that of its row which is furthest from done. */
const stage: readonly Branch[] = ['new-scene', 'fix-scene', 'find-lines', 'landing', 'stale-stamp', 'receipt', 'waits'];

function rowBranch(row: RowFact, receipt: boolean): readonly [Branch, string] {
  if (!row.onMain) return row.prsUnknown ? ['waits', 'its scene is not on main, and the open pull requests are not known'] : row.prs.length ? ['landing', `its scene is in #${row.prs.join(', #')}`] : ['new-scene', 'its scene is nowhere'];
  if (row.parts.some(p => p.greenWithout)) return ['fix-scene', 'its scene stays green without the line'];
  if (row.parts.some(p => !p.measured)) return ['find-lines', 'a part was never measured'];
  if (row.parts.some(p => p.stale)) return ['stale-stamp', 'the scene or a product file changed after its stamp'];
  return receipt ? ['receipt', 'every stamp holds and the judge asks for a receipt'] : ['waits', 'every stamp holds and the judge has not signed yet'];
}

export function greenState(facts: GreenFacts, now: number): State {
  const cells: CellState[] = [], seen = new Set<string>();
  for (const cell of facts.cells) {
    if (cell.status !== 'yellow' || seen.has(cell.id)) continue;
    seen.add(cell.id);
    const parts = cell.rows.flatMap(row => row.parts), measurable = cell.rows.filter(row => row.onMain && row.parts.some(p => !p.measured)).map(row => row.id);
    let branch: Branch, why: string;
    if (cell.guarded || cell.hold || cell.rows.some(row => row.security4 && row.security4 !== 'none') || GUARD.test(cell.id)) { branch = 'person'; why = 'A person must decide this guarded cell'; }
    else if (cell.copied) { branch = 'copied-rows'; why = 'Contract rows are copied'; }
    else if (!cell.rows.length) { branch = 'waits'; why = 'No contract row'; }
    else if (cell.unlisted) { branch = 'write-list'; why = 'A row has no list of its parts yet, or its text changed since'; }
    else if (!parts.length) { branch = 'waits'; why = 'No promise to measure'; }
    else {
      const rows = cell.rows.filter(row => row.parts.length || !row.onMain).map(row => [row.id, ...rowBranch(row, !!cell.receipt)] as const), last = rows.reduce((a, b) => stage.indexOf(a[1]) <= stage.indexOf(b[1]) ? a : b);
      branch = last[1]; why = `${last[0]}: ${last[2]}${branch === 'waits' && cell.judgeSaid ? ` (${cell.judgeSaid})` : ''}${measurable.length && branch !== 'find-lines' ? `; measurable now: ${measurable.join(', ')}` : ''}`;
    }
    const prs = [...new Set(cell.rows.flatMap(row => row.prs))];
    cells.push({ cell: cell.id, branch, why, organ: cell.organ, parts: parts.length, proven: parts.filter(p => p.proven).length, ...(branch === 'landing' ? { prs } : {}) });
  }
  return { at: now, main: facts.main, yellow: cells.length, cells, tookMs: 0, unavailable: facts.unavailable };
}

export type ChunkPort = { readonly running: readonly (readonly string[])[]; readonly measuring: readonly string[]; /** what the last chunk did: that branch stands behind now */ readonly last?: Branch; /** the branches captains may work on now */ readonly captains?: readonly Branch[]; readonly make: (cells: readonly string[]) => { readonly cells: readonly string[]; readonly omitted: readonly { readonly cell: string; readonly reason: string }[] } };
const LOOKS = 12;   // not-policy: how many handfuls one round looks at before it says there is nothing to measure
export function chunkCells(state: State, step: Step, taken: ChunkPort): { chunks: { organ: string; branch: Branch; cells: string[] }[]; left: { cell: string; why: string }[] } {
  const chunks: { organ: string; branch: Branch; cells: string[] }[] = [], left: { cell: string; why: string }[] = [], busy = new Set([...taken.running.flat(), ...taken.measuring]);
  if (state.unavailable.length) return { chunks, left: [{ cell: '', why: `Cannot read: ${state.unavailable.join(', ')}` }] };
  const mine = taken.captains ?? FOR_CAPTAINS, groups = new Map<string, { organ: string; branch: Branch; cells: string[] }>(), seen = new Set<string>();
  for (const c of [...state.cells].sort((a, b) => b.proven - a.proven || a.cell.localeCompare(b.cell))) {
    if (seen.has(c.cell)) continue; seen.add(c.cell);
    if (busy.has(c.cell)) { left.push({ cell: c.cell, why: 'Already being measured' }); continue; }
    if (!mine.includes(c.branch)) { left.push({ cell: c.cell, why: c.why }); continue; }
    const key = `${c.branch} ${c.organ}`, g = groups.get(key) ?? { organ: c.organ, branch: c.branch, cells: [] }; groups.set(key, g); g.cells.push(c.cell);
  }
  // A captain can measure today; the two branches that write scenes are counted and wait behind those.
  // Half of the looks go to the cells nearest to done; the other half stands somewhere else each minute, so that cells nobody can measure hide no other for ever.
  for (const g of groups.values()) { const near = Math.floor(LOOKS / 2) * step.cells, rest = g.cells.slice(near), at = rest.length ? (Math.imul(Math.floor(state.at / 60_000), 2654435761) >>> 0) % rest.length : 0; g.cells = [...g.cells.slice(0, near), ...rest.slice(at), ...rest.slice(0, at)]; }
  const room = Math.max(0, step.chunks - taken.running.length);
  // One line of groups for each branch. The biggest group keeps half of the looks, and the group after it is another one each minute: a group nobody can measure hides no other.
  const line = function* (branch: Branch): Generator<{ organ: string; branch: Branch; cells: string[] }, void> {
    const [big, ...others] = [...groups.values()].filter(g => g.branch === branch).sort((a, b) => b.cells.length - a.cells.length || a.organ.localeCompare(b.organ)); if (!big) return;
    const turn = others.length ? Math.floor(state.at / 60_000) % others.length : 0; let looks = 0;
    for (const g of [big, ...others.slice(turn), ...others.slice(0, turn)]) {
      const most = g === big && others.length ? Math.ceil(LOOKS / 2) : LOOKS;
      // Cells that cannot be measured must not stand in front of the others for ever: their places go to the next ones.
      while (g.cells.length && looks < most) {
        const chosen: string[] = [];
        while (g.cells.length && chosen.length < step.cells && looks < most) {
          const hand = g.cells.splice(0, step.cells - chosen.length); looks++;
          if (branch !== 'find-lines') { chosen.push(...hand); continue; }
          const made = taken.make(hand), no = new Map(made.omitted.map(o => [o.cell, o.reason])), yes = new Set(made.cells);
          for (const cell of hand) if (yes.has(cell) && !no.has(cell)) chosen.push(cell); else left.push({ cell, why: no.get(cell) ?? 'Chunk builder omitted this cell' });
        }
        if (chosen.length) yield { organ: g.organ, branch, cells: chosen };
      }
    }
  };
  // The branches take turns, and the one that had the last chunk stands behind: with one captain, writing lists does not wait for all measuring, nor measuring for all lists.
  let lines = [...mine].sort((a, b) => Number(a === taken.last) - Number(b === taken.last)).map(line);
  while (step.cells > 0 && lines.length && chunks.length < room) lines = lines.filter(l => { if (chunks.length >= room) return true; const next = l.next(); if (next.done) return false; chunks.push(next.value); return true; });
  for (const g of groups.values()) for (const cell of g.cells) left.push({ cell, why: 'Chunk capacity is full' });
  return { chunks, left };
}
