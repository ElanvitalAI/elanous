// GREEN-PREPARE (graph green-prepare@1): green begins before a cell can be measured. S: green-verify@1 proves the cells whose scene stands on main. C: those
// are few, and every other yellow cell had a cause and nobody who took it from there. Q: what does this cell need next, and who does it? A: each round
// says one next step for every yellow cell from facts (./green-needs.ts), sends small bundles of one organ to the bodies that do such a step, and looks at
// the facts again. What a body says about its work never counts: a cell is ready when the board, main and the sealed store say so.
// Observe = the four numbers of the round · judge = the facts of the next round · recover = a cell that fell in measuring or reading comes back with its
// cause; after the last turn it stands on the list for a person. Places: ./green-command-live.ts gives the measuring and the preparing side their share by the stock.
import { carryAgain, readAgain, startFault, type AgainDone } from './green-again.js';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { defaultGraphsDir } from '../../self-implement/graphs-dir.js';
import type { BreakProposal } from './ask-reader.js';

/** One next step for each yellow cell. The words are those of the plan GREEN-PREPARES-ITSELF (12-25). */
export const NEEDS = ['close', 'rewrite', 'write-scene', 'fix-scene', 'rescene', 'repair', 'trace', 'live-rows', 'implement', 'measure', 'sign-wait'] as const;
export type Need = (typeof NEEDS)[number];
export interface PrepareCell { readonly cell: string; /** hash of the promise as it stands on the board */ readonly promise: string; readonly organ: string; readonly need: Need; readonly why: string; /** another mark = something it was read from changed */ readonly mark: string; /** this landing changed no product file and needs a counterfactual proposal */ readonly product?: boolean }
/** What one cell was found to be, and who goes on with it. */
export interface BreakProposalRecord { readonly promise: string; readonly main: string; readonly sceneFiles: Readonly<Record<string, string>>; readonly breaks: readonly BreakProposal[]; readonly mainText: Readonly<Record<string, string>>; readonly why?: string; readonly at: number }
export interface PrepareAnswer { readonly cell: string; readonly verdict?: string; readonly body?: string; /** what stood in the way, when there is no verdict */ readonly why?: string; /** nobody looked at it: no turn is counted */ readonly later?: true; /** a validated (or refused) counterfactual for a scene-only cell */ readonly proposal?: BreakProposalRecord }
export type PrepareSaid = 'runs' | { readonly answers: readonly PrepareAnswer[]; readonly cut?: string };
export interface PreparePorts {
  readonly now: () => number;
  readonly cells: () => readonly PrepareCell[] | Promise<readonly PrepareCell[]>;
  /** cells another program of ours works on now */ readonly elsewhere: () => readonly string[];
  /** steps a body of this graph does */ readonly does: readonly Need[]; /** steps that somebody else already does: the roster, the proving doors, the judge */ readonly others: readonly Need[];
  /** what green-hands@1 does with a cell that has a card, or how that ended */ readonly hands?: (cell: string) => 'lives' | { readonly at: number; readonly no?: string } | undefined;
  /** see PrepareBook.tests */ readonly tests?: number;
  readonly start: (id: string, need: Need, cells: readonly PrepareCell[], limitMs: number) => void; readonly said: (id: string) => PrepareSaid;
}
export interface PreparePolicy { /** bundles at the same time · 0 = no new one */ readonly places: number; /** why there is no new one */ readonly shut?: string; readonly cells: number; readonly turns: number; readonly bundleMs: number; /** a verdict after which nothing about the cell changed in this time was a turn without a result */ readonly resultMs: number }
interface Bundle { readonly id: string; readonly need: Need; readonly cells: readonly string[]; readonly at: number }
interface Kept { need: Need; why: string; mark: string; /** turns that brought nothing, or were undone by the measuring */ turns: number; /** the last start that no server or reader took: no turn, and the next try waits an hour */ lost?: number; /** it was ready once */ ready?: number; card?: { verdict: string; body: string; at: number } }
export interface PrepareBook { count: number; bundles: Bundle[]; cells: Record<string, Kept>; people: Record<string, { why: string; at: number; mark: string }>; /** what became of the asks of `eln green again` */ again?: AgainDone; /** counterfactual proposals and refusals, keyed by cell */ proposals: Record<string, BreakProposalRecord>; /** proposal turns reserved before their reader bundles start */ proposalStarts?: Record<string, { count: number; at: number }>; /** when a cell became ready */ ready: { cell: string; at: number }[]; stock: number; needs: Partial<Record<Need, number>>; /** cells with a verdict that waits for its body */ cards: Record<string, number>; /** yellow cells whose next step nobody does */ idle: Partial<Record<Need, number>>; /** when somebody last looked at the tests of main's repair cells */ tests?: number; at?: number; said?: string }
export interface PrepareLine { readonly running: number; readonly ready: number; readonly stock: number; readonly idle: number; readonly people: number; readonly why: string; /** why no card became a goal */ readonly hands?: string;
  /** cells that a body here could prepare and that no bundle holds */ readonly waiting: number; /** cells left out because their scene cannot be read on main */ readonly unread: number }

/** The start of the cause of a cell that no look can read. */
export const UNREAD = 'its scene cannot be read on main: ';
/** What a round says of its preparing. «ok» = something is being prepared or nothing waits; a fault is an error; a door that is shut on purpose only waits. */
export const preparedOutcome = (line: PrepareLine | { readonly why: string }, shut: boolean): 'ok' | 'waits' | 'error' =>
  !('waiting' in line) ? 'error' : line.running || !line.waiting ? 'ok' : shut ? 'waits' : 'error';

const HOUR = 3_600_000;
export const prepareBookPath = (root: string): string => join(root, 'loop-agents/grid/green-prepare.json');
export function readPrepareBook(root: string): PrepareBook {
  try { const book = JSON.parse(readFileSync(prepareBookPath(root), 'utf8')) as PrepareBook; return { ...book, proposals: book.proposals ?? {} }; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { count: 0, bundles: [], cells: {}, people: {}, proposals: {}, ready: [], stock: 0, needs: {}, cards: {}, idle: {} }; throw e; }
}

/** Reserve proposal turns before a bundle process starts; a crashed process cannot silently refill the hourly allowance. */
export function reserveProposalBundle(root: string, id: string, count: number, at = Date.now()): void {
  const path = prepareBookPath(root), book = readPrepareBook(root), starts = (book as PrepareBook & { proposalStarts?: Record<string, { count: number; at: number }> }).proposalStarts ?? {};
  if (!starts[id]) starts[id] = { count, at };
  (book as PrepareBook & { proposalStarts: Record<string, { count: number; at: number }> }).proposalStarts = starts;
  mkdirSync(join(root, 'loop-agents/grid'), { recursive: true }); writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(book)); renameSync(`${path}.${process.pid}.tmp`, path);
}

/** One pool of places for the measuring and the preparing side, as large as the larger of the two may be. Too few cells wait to be measured: preparing gets
 *  most of it; too many: measuring does. Each side keeps one, and what a side cannot use goes to the other. `most`: what each side may have at all. */
export function sharePlaces(stock: number, lines: { readonly low: number; readonly high: number }, most: { readonly measure: number; readonly prepare: number }): { readonly measure: number; readonly prepare: number } {
  if (!most.measure || !most.prepare) return most;
  const pool = Math.max(2, most.measure, most.prepare), part = stock < lines.low ? 0.75 : stock > lines.high ? 0.25 : 0.5;
  const measure = Math.min(most.measure, pool - Math.min(pool - 1, Math.max(1, Math.round(pool * part)))); return { measure, prepare: Math.min(most.prepare, pool - measure) };
}

export async function runGreenPrepare(root: string, p: PreparePorts, policy: PreparePolicy): Promise<PrepareLine> {
  const path = prepareBookPath(root), book = readPrepareBook(root), now = p.now();
  const save = (): void => { mkdirSync(join(root, 'loop-agents/grid'), { recursive: true }); writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(book)); renameSync(`${path}.${process.pid}.tmp`, path); };
  const short = (e: unknown): string => String(e instanceof Error ? e.message : e).split('\n')[0]!.slice(0, 200);
  let cells = new Map<string, PrepareCell>(), why = '';
  /** One turn that brought nothing. After the last one the cell waits for a person with its cause, until something about it changes. */
  const turned = (cell: string, cause: string): void => {
    const c = cells.get(cell), k = book.cells[cell]; if (!c || !k) return;
    // 12-31: 60 cells stood on the list for a person because a server or a reader had not started. Nothing of them was read, so it is not one of their turns.
    if (startFault(cause)) { k.why = cause; k.lost = now; return; }
    k.turns++; k.why = cause; if (k.turns >= policy.turns) { book.people[cell] = { why: `${c.need}: ${cause}`, at: now, mark: c.mark }; k.turns = 0; }
  };
  const look = async (): Promise<void> => {
    cells = new Map((await p.cells()).map(c => [c.cell, c]));
    for (const cell of Object.keys(book.cells)) if (!cells.has(cell)) delete book.cells[cell];   // green, or gone from the board
    for (const [cell, x] of Object.entries(book.people)) if (cells.get(cell)?.mark !== x.mark) delete book.people[cell];
    carryAgain(book, readAgain(root), now);
    for (const c of cells.values()) {
      const was = book.cells[c.cell], done = c.need === 'measure' || c.need === 'sign-wait';
      if (!was) { book.cells[c.cell] = { need: c.need, why: c.why, mark: c.mark, turns: 0, ...(done ? { ready: now } : {}) }; continue; }
      const hand = was.card && p.hands?.(c.cell), ended = hand && hand !== 'lives' && hand.at > was.card!.at ? hand : undefined;
      if (was.mark === c.mark && hand === 'lives') continue;   // the work of its card runs: the time for a result starts after it
      if (was.mark === c.mark && ended?.no) { const { verdict } = was.card!; delete was.card; turned(c.cell, `${verdict}: ${ended.no}`.slice(0, 200)); continue; }
      if (was.mark === c.mark) { if (was.card && now - (ended?.at ?? was.card.at) > policy.resultMs) { const { verdict, body } = was.card; delete was.card; turned(c.cell, `${verdict} by ${body} changed nothing in time`); } continue; }
      const fell = was.ready !== undefined && !done;
      const tried = was.need === c.need ? was.card?.verdict : undefined;
      was.need = c.need; was.why = c.why; was.mark = c.mark; delete was.card; delete was.lost;
      if (done && was.ready === undefined) { was.ready = now; book.ready.push({ cell: c.cell, at: now }); }
      if (fell) { delete was.ready; turned(c.cell, `it came back: ${c.why}`); } else if (tried) turned(c.cell, `${tried} did not help: ${c.why}`);
    }
    book.ready = book.ready.filter(r => now - r.at < 24 * HOUR);
  };
  const collect = (): void => {
    for (const b of [...book.bundles]) {
      let said: PrepareSaid; try { said = p.said(b.id); } catch (e) { said = { answers: [], cut: short(e) }; }
      if (said === 'runs') { if (now - b.at <= policy.bundleMs) continue; said = { answers: [], cut: 'it said nothing for too long' }; }
      for (const cell of b.cells) {
        const a = said.answers.find(x => x.cell === cell), k = book.cells[cell]; if (!k || k.need !== b.need) continue;   // the facts already say something else
        if (a?.later) continue;
        if (a?.proposal) {
          book.proposals[cell] = a.proposal;
          if (a.proposal.why || !a.proposal.breaks.length) book.people[cell] = { why: `${b.need}: ${a.proposal.why ?? 'the reader named no product line'}`, at: now, mark: cells.get(cell)?.mark ?? k.mark };
          else delete book.people[cell];
          continue;
        }
        if (a?.verdict === 'person') { book.people[cell] = { why: a.why ?? 'a look says so', at: now, mark: k.mark }; continue; }
        if (a?.verdict && a.body) k.card = { verdict: a.verdict, body: a.body, at: now }; else turned(cell, a?.why ?? said.cut ?? 'the body gave no answer for it');
      }
      book.bundles = book.bundles.filter(x => x.id !== b.id); save();
    }
  };
  const free = (): PrepareCell[] => { const busy = new Set([...book.bundles.flatMap(b => b.cells), ...p.elsewhere()]); return [...cells.values()].filter(c => !busy.has(c.cell) && !book.people[c.cell] && !book.cells[c.cell]?.card && now - (book.cells[c.cell]?.lost ?? -HOUR) >= HOUR
    // Of the cells to measure only one whose landing changed no product file asks a body here: for the line to break, once.
    && (c.need !== 'measure' || c.product === false && !book.proposals[c.cell]?.breaks.length)); };
  const nothing = p.does.length ? 'no cell is left that a body here can prepare' : 'no body of this graph prepares cells yet';
  const open = (): void => {
    if (!policy.places) { why = policy.shut ?? nothing; return; }
    let room = policy.places - book.bundles.length; const waiting = free();
    // The step with the shortest way to green first; in it the organ with the most cells, which share most of what a body has to read.
    for (const need of p.does) while (room > 0) {
      const mine = waiting.filter(c => c.need === need); if (!mine.length) break;
      const organs = new Map<string, number>(); for (const c of mine) organs.set(c.organ, (organs.get(c.organ) ?? 0) + 1);
      const organ = [...organs].sort((a, b) => Math.min(b[1], policy.cells) - Math.min(a[1], policy.cells) || a[0].localeCompare(b[0]))[0]![0], names = mine.filter(c => c.organ === organ).sort((a, b) => (book.cells[a.cell]?.turns ?? 0) - (book.cells[b.cell]?.turns ?? 0)).slice(0, policy.cells);
      waiting.splice(0, waiting.length, ...waiting.filter(c => !names.includes(c))); room--;
      // In the book first: a bundle of which nobody knows whether it started counts as started.
      const b: Bundle = { id: `green-prepare-${++book.count}`, need, cells: names.map(c => c.cell), at: now }; book.bundles.push(b); save();
      try { p.start(b.id, need, names, policy.bundleMs); } catch (e) { book.bundles = book.bundles.filter(x => x !== b); for (const c of b.cells) turned(c, `the body did not start: ${short(e)}`); }
    }
    if (room > 0) why = nothing;
  };
  const say = (): void => {
    const done = new Set<Need>([...p.does, ...p.others]); book.needs = {}; book.idle = {}; book.cards = {}; book.stock = 0;
    for (const c of cells.values()) {
      const need = c.need, card = book.cells[c.cell]?.card; book.needs[need] = (book.needs[need] ?? 0) + 1; if (need === 'measure') book.stock++;
      if (card) book.cards[card.verdict] = (book.cards[card.verdict] ?? 0) + 1;
      if (!done.has(need) && !card && !book.people[c.cell]) book.idle[need] = (book.idle[need] ?? 0) + 1;
    }
    book.at = now; book.tests = p.tests ?? 0; book.said = why; save();
  };
  const step = (run: () => void | Promise<void>): InProcessHandler => async () => {
    try { await run(); return { ok: true, outcome: 'ok', result: {} }; } catch (e) { why = short(e); return { ok: true, outcome: 'failed', result: {}, evidence: { why } }; }
  };
  const handlers: InProcessHandlerRegistry = { 'green-prepare-look': step(look), 'green-prepare-collect': step(collect), 'green-prepare-open': step(open), 'green-prepare-say': step(say) };
  const run = await runGraph(join(defaultGraphsDir(), 'units/grid/green-prepare.yaml'), { quiet: true, deps: { root, inProcessHandlers: handlers } });
  if (run.status !== 'done') throw new Error(why || `green-prepare: ${run.status}`);
  return { running: book.bundles.length, ready: book.ready.filter(r => now - r.at < HOUR).length, stock: book.stock, idle: Object.values(book.idle).reduce((n, x) => n + x, 0), people: Object.keys(book.people).length, why,
    waiting: free().filter(c => p.does.includes(c.need)).length, unread: [...cells.values()].filter(c => c.why.startsWith(UNREAD)).length };
}
