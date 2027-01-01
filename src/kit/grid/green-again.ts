// `eln green again`: takes cells off the list «waits for a person» when what kept them was a start that never happened, not the cell. 12-31: a start command too
// long for Linux was refused 399 times; each refusal cost a cell one of its three turns, and 14 cells stood on the list although nothing of them had been read.
//
// A sensitive cell goes only with DIRECTOR's row «GREEN-AGAIN-<CELL>-OK», written after the failure. A row counts for one ask; the next failure needs a new one.
//
// It gives the turns back and nothing else: no green, no reading, no refusal is touched. The one round of green-prepare writes its book; this door only lays an
// ask beside it, and the next round carries it out or says why not. Every ask keeps the old state, so it can be taken back.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GoalContract } from '../goal-contract/index.js';
import { sensitiveContract } from '../cell-proof/sensitive.js';
import type { PrepareBook } from './green-prepare.js';

export const AGAIN_MOST = 20; // not-policy: the CEO's desk allowed 20 cells a call (12-31)
interface OldState { readonly why: string; readonly at: number; readonly mark: string; readonly turns: number }
export interface AgainCell { readonly cell: string; readonly was: OldState; /** the starts that were refused */ readonly batches: readonly string[]; /** when DIRECTOR's row was written that let a sensitive cell go */ readonly row?: string }
export type AgainRow = { readonly id: string; readonly at: number; readonly by: string; readonly why: string } & ({ readonly kind: 'again'; readonly cells: readonly AgainCell[] } | { readonly kind: 'undo'; readonly of: string });
/** What became of an ask, by its id. */
export type AgainDone = Record<string, { readonly at: number; readonly cells: Readonly<Record<string, string>> }>;

export const againPath = (root: string): string => join(root, 'loop-agents/grid/green-again.jsonl');
export function readAgain(root: string): AgainRow[] {
  let text: string; try { text = readFileSync(againPath(root), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  // One torn line is one lost ask; it may not stop the round that prepares every other cell.
  return text.split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as AgainRow]; } catch (e) { console.error(`green-again: a line cannot be read: ${String(e).slice(0, 120)}`); return []; } });
}
export function layAgain(root: string, row: AgainRow): void { mkdirSync(dirname(againPath(root)), { recursive: true }); appendFileSync(againPath(root), `${JSON.stringify(row)}\n`); }

export interface AgainFacts { readonly book: Pick<PrepareBook, 'people' | 'cells'>; readonly contract: (cell: string) => GoalContract | null | undefined; /** DIRECTOR refused it by name */ readonly refusedByName: (cell: string) => boolean; /** when DIRECTOR last wrote that this sensitive cell may go */ readonly allowed: (cell: string) => string | undefined; /** the asks so far */ readonly asked: readonly AgainRow[]; readonly now: number; /** starts of this cell's work that no server took */ readonly refusedStarts: (cell: string) => readonly string[] }
/** DIRECTOR's row for this cell, when it still counts: written after the cell came on the list, and no ask has used it. */
function directorRow(cell: string, since: number, f: Pick<AgainFacts, 'allowed' | 'asked' | 'now'>): { readonly at: string } | { readonly no: string } {
  const at = f.allowed(cell), t = Date.parse(at ?? '');
  if (!at) return { no: '' };
  if (!(t > since && t <= f.now)) return { no: `; the row of ${at} was not written after this failure` };
  if (f.asked.some(a => a.kind === 'again' && a.cells.some(c => c.cell === cell && c.row === at))) return { no: `; the row of ${at} is used` };
  return { at };
}
/** Which of the named cells may go, and why the others stay. */
export function planAgain(names: readonly string[], f: AgainFacts): { readonly go: readonly AgainCell[]; readonly stay: Readonly<Record<string, string>> } {
  const go: AgainCell[] = [], stay: Record<string, string> = {};
  for (const cell of new Set(names)) {
    const person = f.book.people[cell], contract = f.contract(cell);
    if (!person) { stay[cell] = 'it does not wait for a person'; continue; }
    if (f.refusedByName(cell)) { stay[cell] = 'DIRECTOR refused it by name'; continue; }
    if (!contract) { stay[cell] = 'its promise cannot be read, so nobody knows whether it is sensitive: DIRECTOR decides'; continue; }
    const row = sensitiveContract(contract) ? directorRow(cell, person.at, f) : null;
    if (row && 'no' in row) { stay[cell] = `it is about money, secrets, permissions, deletion or customers: DIRECTOR decides${row.no}`; continue; }
    const batches = f.refusedStarts(cell);
    // The line of the list itself must say it: a cell that a reader sent to a person stays, also when a start of it was once refused.
    if (!startFault(person.why)) { stay[cell] = `its own cause stands: ${person.why}`; continue; }
    if (!batches.length && !readerFault(person.why)) { stay[cell] = 'no refused start of it is written down'; continue; }
    go.push({ cell, was: { ...person, turns: f.book.cells[cell]?.turns ?? 0 }, batches, ...(row ? { row: row.at } : {}) });
  }
  return { go, stay };
}
const NO_SERVER = /mission startup shell failed/u, NO_READER = /(?:^|: )(?:reader is not available|Antigravity did not start within|the body did not start: )/u;
/** A cause that says that no server or no reader took the start, so nothing of the cell was read. */
export const startFault = (why: string): boolean => NO_SERVER.test(why) || NO_READER.test(why);
/** Such a start leaves no batch behind: the line on the list is the whole record of it. */
export const readerFault = (why: string): boolean => !NO_SERVER.test(why) && NO_READER.test(why);

/** The round's part: carries out what was asked since. A cell that changed meanwhile is left as it is. */
export function carryAgain(book: Pick<PrepareBook, 'people' | 'cells' | 'again' | 'bundles'>, rows: readonly AgainRow[], now: number): void {
  const done: AgainDone = book.again ??= {}, asks = new Map(rows.map(r => [r.id, r]));
  for (const row of rows) {
    if (done[row.id]) continue;
    const said: Record<string, string> = {}, ask = row.kind === 'undo' ? asks.get(row.of) : row;
    for (const { cell, was } of ask?.kind === 'again' ? ask.cells : []) {
      const kept = book.cells[cell], person = book.people[cell];
      if (row.kind === 'again') {
        if (!kept || !person || person.mark !== was.mark || person.at !== was.at) { said[cell] = 'left: something about it changed meanwhile'; continue; }
        delete book.people[cell]; kept.turns = 0; said[cell] = 'again';
      } else if (done[row.of]?.cells[cell] !== 'again') said[cell] = 'left: it was not taken off the list';
      else if (!kept || kept.mark !== was.mark || kept.card || person || book.bundles.some(b => b.cells.includes(cell))) said[cell] = 'left: it went on meanwhile';
      else { book.people[cell] = { why: was.why, at: was.at, mark: was.mark }; kept.turns = was.turns; said[cell] = 'back on the list'; }
    }
    done[row.id] = { at: now, cells: said };
  }
}
