import { randomUUID } from 'node:crypto';
// GREEN-HANDS (graph green-hands@1): who does what a card says? S: green-triage@1 leaves one card for a yellow cell: the verdict, the lines and the next step.
// C: «green-hands» stood on it as a name and nobody was there, so twelve hours later the cell counted as «nothing changed». Q: how does a card become work,
// and how does the work come back? A: cards become goals of the fleet through the door that is there. Words come back as a commit and change the board, never
// the repository; a scene or a repair comes back as a pull request. A cause that more than a few cells share becomes one goal for the shared part.
// Observe = this book · judge = the facts of the next round, never what a body says · recover = a goal that ends without a result gives its cells back to
// green-prepare@1 with the cause, as one turn. Live: ./green-hands-live.ts
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { defaultGraphsDir } from '../../self-implement/graphs-dir.js';

export const HANDS = 'green-hands';
export type Work = 'text' | 'scene' | 'shared' | 'product' | 'bind' | 'evidence' | 'hold';
/** A card with what a goal needs of its cell. `when` = the time of the card: a newer card is new work. */
export interface HandCard { readonly cell: string; readonly promise: string; readonly organ: string; readonly sensitive: boolean; readonly verdict: string; readonly depth: string; readonly at: readonly string[]; readonly why: string; readonly next: string; readonly drops?: readonly string[]; readonly when: number; readonly endedPr?: number }
export interface HandGoal { readonly id: string; readonly kind: Work; readonly cells: readonly string[]; readonly promises: Readonly<Record<string, string>>; readonly at: number; readonly sensitive?: true; /** the file that a shared goal is about */ readonly key?: string; /** `cell #number` of an evidence door */ readonly prs?: readonly number[]; run?: string; pr?: number; /** when its pull request was first seen as finished work */ opened?: number; findings?: readonly string[]; readonly fromScene?: true; readonly afterProduct?: true }
/** A new text of a cell. It waits for DIRECTOR first, then it goes onto the board. */
export interface NewText { readonly n: number; readonly cell: string; readonly promise: string; readonly files: readonly TextFile[]; readonly at: number; readonly makerSessionId?: string; readonly makerCompany?: string }
export interface TextFile { readonly cell: string; readonly file: string; /** a new cell: what a split took out of the old one */ readonly title?: string }
export type HandSaid = 'runs' | { /** the number of the asked goal */ readonly run?: string; readonly cut?: string; /** cells for which it did not work, with the cause */ readonly no?: Readonly<Record<string, string>> };
export interface Asked { readonly state: 'runs' | 'done' | 'ended'; readonly pr?: number; readonly commit?: string; readonly makerSessionId?: string; readonly makerCompany?: string; readonly why: string; readonly product?: string; readonly past?: string }
export interface HandsPorts {
  readonly now: () => number; readonly cards: () => readonly HandCard[]; /** hash of the promise of a yellow cell; null = it is not yellow any more */ readonly promise: (cell: string) => string | null; readonly elsewhere: () => readonly string[];
  /** a process of its own: it writes and asks the goal, or changes the board */ readonly start: (goal: HandGoal, cards: readonly HandCard[], texts: readonly NewText[]) => void; readonly said: (id: string) => HandSaid;
  readonly asked: (run: string) => Asked; readonly landed: (pr: number) => boolean;
  /** the new text of a cell from that commit, looked at by a program, laid down for a person to read */ readonly text: (commit: string, cell: string, drops: readonly string[]) => readonly TextFile[] | { readonly no: string }; /** the same without a body: only lines go */ readonly drop: (card: HandCard) => readonly TextFile[] | { readonly no: string };
  /** a person takes a text back by taking its file away */ readonly stands: (t: NewText) => boolean;
}
export interface HandsPolicy { /** goals at the same time · 0 = no new one */ readonly goals: number; readonly shut?: string; /** new ones in a round */ readonly round: number; /** cells of one goal for words */ readonly cells: number; /** more cells than this with one cause: the shared part is one goal */ readonly shared: number; /** so many texts are read by DIRECTOR before they go on … */ readonly readFirst: number; /** … and so many he has read */ readonly read: number; readonly doorMs: number; /** after its pull request opened it lands within it */ readonly landMs: number }
interface Told { readonly at: number; readonly no?: string }
export interface HandsBook { count: number; texts: number; goals: HandGoal[]; waiting: NewText[]; /** cell → the card that was taken */ taken: Record<string, number>; /** how the last work for a cell ended */ told: Record<string, Told>; ended: { id: string; kind: Work; cells: number; at: number; failed: number; why: string }[]; at?: number; said?: string; /** cells whose new text waits for DIRECTOR */ reading?: string[] }

const HOUR = 3_600_000, KINDS = ['shared', 'scene', 'text', 'product'] as const;
export const handsBookPath = (root: string): string => join(root, 'loop-agents/grid/green-hands.json');
export function readHandsBook(root: string): HandsBook {
  try { return JSON.parse(readFileSync(handsBookPath(root), 'utf8')) as HandsBook; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { count: 0, texts: 0, goals: [], waiting: [], taken: {}, told: {}, ended: [] }; throw e; }
}
/** What the preparing side has to know of a cell with a card: somebody works on it, or how that ended. */
export function handsOn(book: HandsBook, cell: string): 'lives' | Told | undefined { return book.goals.some(g => g.cells.includes(cell)) || book.waiting.some(t => t.cell === cell) ? 'lives' : book.told[cell]; }
export const textsBefore = (waiting: readonly NewText[], p: Pick<HandsPolicy, 'read' | 'readFirst'>): NewText[] => waiting.filter(t => p.read < p.readFirst && t.n > p.read);

export async function runGreenHands(root: string, p: HandsPorts, policy: HandsPolicy): Promise<{ readonly goals: number; readonly reading: number; readonly why: string }> {
  const path = handsBookPath(root), book = readHandsBook(root), now = p.now(); let why = '';
  const save = (): void => { mkdirSync(join(root, 'loop-agents/grid'), { recursive: true }); writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(book)); renameSync(`${path}.${process.pid}.tmp`, path); };
  const short = (e: unknown): string => String(e instanceof Error ? e.message : e).split('\n')[0]!.slice(0, 200);
  const tell = (cell: string, no?: string): void => { book.told[cell] = { at: now, ...(no ? { no } : {}) }; };
  const end = (g: HandGoal, no: Readonly<Record<string, string>>, open: readonly string[] = []): void => {
    for (const c of g.cells) if (!open.includes(c) && g.kind !== 'hold') tell(c, no[c]);
    const bad = Object.values(no); book.goals = book.goals.filter(x => x !== g); book.ended.push({ id: g.id, kind: g.kind, cells: g.cells.length, at: now, failed: bad.length, why: bad[0] ?? '' }); save();
  };
  const all = (g: HandGoal, cause: string): Record<string, string> => Object.fromEntries(g.cells.map(c => [c, cause]));
  /** Lays a text down for its reader; the cell stays taken until the text is on the board. */
  const lay = (cell: string, promise: string, got: readonly TextFile[] | { readonly no: string }, maker?: Pick<Asked, 'makerSessionId' | 'makerCompany'>): string | null => {
    if ('no' in got) return got.no; book.waiting = [...book.waiting.filter(t => t.cell !== cell), { n: ++book.texts, cell, promise, files: got, at: now, ...(maker?.makerSessionId ? { makerSessionId: maker.makerSessionId } : {}), ...(maker?.makerCompany ? { makerCompany: maker.makerCompany } : {}) }]; return null;
  };
  const begin = (kind: Work, cells: readonly string[], cards: readonly HandCard[], more: Partial<HandGoal> = {}, texts: readonly NewText[] = []): void => {
    const g: HandGoal = { id: `green-hands-${++book.count}`, kind, cells, promises: Object.fromEntries(cells.map(c => [c, cards.find(x => x.cell === c)?.promise ?? p.promise(c) ?? ''])), at: now, ...(cards.some(c => c.sensitive) ? { sensitive: true as const } : {}), ...more };
    // In the book first: work of which nobody knows whether it started counts as started.
    book.goals.push(g); for (const c of cards) book.taken[c.cell] = c.when; save();
    try { p.start(g, cards, texts); } catch (e) { end(g, all(g, `the goal did not start: ${short(e)}`)); }
  };
  const collect = (): void => {
    for (const g of [...book.goals]) {
      if (!g.run) {
        let said: HandSaid; try { said = p.said(g.id); } catch (e) { said = { cut: short(e) }; }
        if (said === 'runs') { if (now - g.at <= policy.doorMs) continue; said = { cut: 'it said nothing for too long' }; }
        // An unread or failed hold door is tried again next round.
        if (g.kind === 'hold' && (said.cut || Object.keys(said.no ?? {}).length)) for (const x of book.goals) if (x !== g && x.pr === g.prs?.[0]) delete x.pr;
        if (said.run) { g.run = said.run; save(); continue; }
        if (said.cut) { end(g, all(g, said.cut)); if (g.kind === 'bind') book.waiting = book.waiting.filter(t => !g.cells.includes(t.cell)); save(); continue; }
        if (g.kind === 'bind') book.waiting = book.waiting.filter(t => !g.cells.includes(t.cell)); end(g, said.no ?? {}); continue;
      }
      let a: Asked; try { a = p.asked(g.run); } catch (e) { why = short(e); continue; }   // the ledger of the fleet cannot be read now: the next round asks again
      if (a.pr && g.pr !== a.pr) { g.pr = a.pr; save(); if (g.sensitive) begin('hold', g.cells, [], { prs: [a.pr] }); }
      if (a.state === 'runs') continue; if (a.state === 'ended') { end(g, all(g, a.why || 'the goal ended without a result')); continue; }
      if (g.kind === 'scene' && !g.pr && a.product) {
        end(g, {});
        for (const c of g.cells) {
          const existing = book.goals.find(x => x.kind === 'product' && x.cells.includes(c));
          if (existing) {
            if (!existing.findings?.includes(a.product)) { existing.findings = [...(existing.findings ?? []), a.product]; save(); }
            continue;
          }
          const card = seen.get(c) ?? { cell: c, promise: g.promises[c] ?? p.promise(c) ?? '', organ: '', sensitive: !!g.sensitive, verdict: 'rebuild', depth: 'D3', at: [], why: a.product, next: a.product, when: now };
          begin('product', [c], [card], { findings: [a.product], fromScene: true, ...(g.sensitive || card.sensitive ? { sensitive: true as const } : {}) });
        }
        continue;
      }
      if (g.kind === 'product' && !g.pr && a.past) {
        end(g, {});
        for (const c of g.cells) {
          const card = seen.get(c) ?? { cell: c, promise: g.promises[c] ?? p.promise(c) ?? '', organ: '', sensitive: !!g.sensitive, verdict: 'words', depth: 'D3', at: [], why: a.past, next: a.past, when: now };
          if (g.sensitive || card.sensitive) { tell(c, 'DIRECTOR writes the text of a sensitive cell'); save(); continue; }
          begin('text', [c], [{ ...card, verdict: 'words', why: a.past, next: a.past }], { findings: [a.past] });
        }
        continue;
      }
      if (g.kind === 'text') {
        if (!a.commit) { end(g, all(g, 'the goal ended without a commit')); continue; }
        const no: Record<string, string> = {}, open: string[] = [];
        for (const c of g.cells) { let bad: string | null; try { bad = p.promise(c) === g.promises[c] ? lay(c, g.promises[c]!, p.text(a.commit, c, dropsOf(c)), a) : 'the promise changed while its text was written'; } catch (e) { bad = short(e); } if (bad) no[c] = bad; else open.push(c); }
        end(g, no, open); continue;
      }
      if (!g.pr) { end(g, all(g, 'the goal ended without a pull request')); continue; }
      if (p.landed(g.pr)) {
        end(g, {});
        if (g.kind === 'product' && g.fromScene) for (const c of g.cells) {
          if (p.promise(c) === null || book.goals.some(x => x.kind === 'scene' && x.cells.includes(c))) continue;
          const card = seen.get(c) ?? { cell: c, promise: g.promises[c] ?? p.promise(c) ?? '', organ: '', sensitive: !!g.sensitive, verdict: 'scene', depth: 'D3', at: [], why: 're-ask scene after product goal landed', next: 're-ask scene', when: now };
          begin('scene', [c], [card], { afterProduct: true, ...(g.sensitive || card.sensitive ? { sensitive: true as const } : {}) });
        }
        continue;
      }
      g.opened ??= now; if (now - g.opened > policy.landMs) end(g, all(g, `#${g.pr} did not land in time`)); else save();
    }
    for (const [c, t] of Object.entries(book.told)) if (now - t.at > 72 * HOUR) delete book.told[c]; book.ended = book.ended.filter(e => now - e.at < 24 * HOUR);
  };
  const seen = new Map(p.cards().map(c => [c.cell, c])), dropsOf = (cell: string): readonly string[] => seen.get(cell)?.drops ?? [];
  const open = (): void => {
    for (const t of [...book.waiting]) if (!book.goals.some(g => g.kind === 'bind' && g.cells.includes(t.cell))) {
      const gone = p.promise(t.cell) !== t.promise ? 'the promise changed while its text waited' : !p.stands(t) ? 'DIRECTOR did not take its new text' : ''; if (gone) { book.waiting = book.waiting.filter(x => x !== t); tell(t.cell, gone); }
    }
    const busy = new Set([...p.elsewhere(), ...book.goals.flatMap(g => g.cells), ...book.waiting.map(t => t.cell)]), cards = [...seen.values()].filter(c => !busy.has(c.cell) && book.taken[c.cell] !== c.when && p.promise(c.cell) === c.promise);
    for (const c of cards) if (c.endedPr) { book.taken[c.cell] = c.when; tell(c.cell, c.sensitive && c.cell === `LAND-REPAIR-${c.endedPr}` ? 'DIRECTOR writes the text of a sensitive cell' : `its pull request #${c.endedPr} already landed: it ends, it is not written again`); }
    // Money, secrets, deletion, customers and rights: no program changes such a promise.
    for (const c of cards.filter(c => !c.endedPr && c.sensitive && (c.verdict === 'words' || c.verdict === 'split' || c.drops?.length))) { book.taken[c.cell] = c.when; tell(c.cell, 'DIRECTOR writes the text of a sensitive cell'); }
    if (policy.shut || !policy.goals) { why = policy.shut ?? 'goals are switched off'; return; }
    const held = textsBefore(book.waiting, policy), texts = book.waiting.filter(t => !held.includes(t)).slice(0, policy.cells);
    if (texts.length && !book.goals.some(g => g.kind === 'bind')) begin('bind', texts.map(t => t.cell), [], {}, texts);
    // What a program already knows needs no body.
    const bound = cards.filter(c => !c.endedPr && c.verdict === 'method' && c.depth === 'D0' && /^bind #\d/u.test(c.next)).slice(0, policy.cells);
    if (bound.length && !book.goals.some(g => g.kind === 'evidence')) begin('evidence', bound.map(c => c.cell), bound);
    for (const c of cards.filter(c => !c.endedPr && !c.sensitive && c.verdict === 'method' && c.drops?.length)) { book.taken[c.cell] = c.when; let no: string | null; try { no = lay(c.cell, c.promise, p.drop(c), { makerSessionId: `program:${randomUUID()}`, makerCompany: 'program' }); } catch (e) { no = short(e); } if (no) tell(c.cell, no); }
    const left = cards.filter(c => !(c.verdict === 'method' && (c.drops?.length || c.depth === 'D0')) && book.taken[c.cell] !== c.when), look = left.filter(c => c.verdict === 'scene' || c.verdict === 'method');
    const byFile = new Map<string, HandCard[]>(); for (const c of look) for (const f of new Set(c.at.filter(a => !a.startsWith('goal:')).map(a => a.replace(/:\d+$/u, '')))) byFile.set(f, [...byFile.get(f) ?? [], c]);
    const lists: Record<(typeof KINDS)[number], (() => void)[]> = { shared: [], scene: [], text: [], product: [] }, common = new Set<HandCard>(), living = new Set(book.goals.flatMap(g => g.key ?? []));
    for (const [file, mine] of [...byFile].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
      const free = mine.filter(c => !common.has(c)); if (living.has(file)) { for (const c of free) common.add(c); continue; }   // its shared part is being repaired: the cell is looked at again after it
      if (free.length <= policy.shared) continue; for (const c of free) common.add(c); lists.shared.push(() => begin('shared', free.map(c => c.cell), free, { key: file }));
    }
    for (const c of look) if (!common.has(c)) lists.scene.push(() => begin('scene', [c.cell], [c]));
    for (const c of left.filter(c => c.verdict === 'rebuild')) lists.product.push(() => begin('product', [c.cell], [c]));
    const organs = new Map<string, HandCard[]>(); for (const c of left.filter(c => c.verdict === 'words' || c.verdict === 'split')) { const k = c.organ; organs.set(k, [...organs.get(k) ?? [], c]); }
    for (const [, mine] of [...organs].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) for (let i = 0; i < mine.length; i += policy.cells) { const part = mine.slice(i, i + policy.cells); lists.text.push(() => begin('text', part.map(c => c.cell), part)); }
    // One of each kind in turn, so that many cards of one kind do not hold up the others.
    // A goal holds a place while a body works on it. Once its pull request is open no body does: it waits for the train (up to hands_land_hours), its cells stay taken,
    // and its place is free. 12-26 15:59: 10 of 12 places were held by goals whose pull requests had been open for two to five hours, and no goal of words could start.
    let room = Math.min(policy.round, policy.goals - book.goals.filter(g => KINDS.includes(g.kind as (typeof KINDS)[number]) && g.pr === undefined).length);
    while (room > 0 && KINDS.some(k => lists[k].length)) for (const k of KINDS) if (room > 0 && lists[k].length) { lists[k].shift()!(); room--; }
    if (!cards.length) why = 'no card waits for a hand'; else if (KINDS.some(k => lists[k].length)) why = `${policy.goals} goals at the same time at most, ${policy.round} new ones in a round`;
  };
  const step = (run: () => void): InProcessHandler => async () => { try { run(); return { ok: true, outcome: 'ok', result: {} }; } catch (e) { why = short(e); return { ok: true, outcome: 'failed', result: {}, evidence: { why } }; } };
  const handlers: InProcessHandlerRegistry = { 'green-hands-collect': step(collect), 'green-hands-open': step(open), 'green-hands-say': step(() => { book.at = now; book.said = why; book.reading = textsBefore(book.waiting, policy).map(t => t.cell); save(); }) };
  const run = await runGraph(join(defaultGraphsDir(), 'units/grid/green-hands.yaml'), { quiet: true, deps: { root, inProcessHandlers: handlers } });
  if (run.status !== 'done') throw new Error(why || `green-hands: ${run.status}`);
  return { goals: book.goals.length, reading: textsBefore(book.waiting, policy).length, why };
}
