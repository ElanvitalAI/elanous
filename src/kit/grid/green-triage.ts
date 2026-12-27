// GREEN-TRIAGE (graph green-triage@1): what does one yellow cell need? S: ./green-needs.ts reads from facts why a cell cannot be measured. C: the same cause
// has many cures: words that promise nothing, code that does not do it, a scene that looks elsewhere. Q: which one is it, and how do we know that the reader
// looked? A: five depths, the cheapest first; one verdict of nine on a card with no empty place; and a program that refuses an answer which only dodges.
// Observe = one line for each look in the card file · judge = `voidWhy`, and another conversation for one card of twenty · recover = a dodge sends another
// conversation one depth down, a brain that dodges too often is not asked again, and two dodges put the cell on DIRECTOR's list.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { defaultGraphsDir } from '../../self-implement/graphs-dir.js';

export const VERDICTS = ['again', 'method', 'words', 'scene', 'rebuild', 'split', 'merge', 'close', 'person'] as const;
export type Verdict = (typeof VERDICTS)[number];
const DEPTHS = ['D0', 'D1', 'D2', 'D3', 'D4'] as const;
export type Depth = (typeof DEPTHS)[number];
/** What a look says: one verdict with its ground, or that a deeper look is needed. */
export interface Look { readonly verdict?: string; readonly deeper?: string; /** `file:line` on main, or `goal:<row>` */ readonly at?: readonly string[]; /** the text of those lines: a number alone may be made up */ readonly quotes?: readonly string[]; readonly why?: string; readonly next?: string; /** what was tried, and where it stopped */ readonly tried?: string; readonly stuck?: string; /** the cell that has the same promise */ readonly into?: string; /** rows that should go */ readonly drops?: readonly string[] }
export interface Card { readonly cell: string; readonly depth: Depth; readonly verdict: Verdict; readonly at: readonly string[]; readonly why: string; readonly next: string; readonly body: string; readonly back: number; readonly sensitive: boolean; readonly brain: string; readonly sessionId?: string; readonly model?: string; readonly at_ms: number; readonly took_ms: number; readonly mark: string; readonly into?: string; readonly drops?: readonly string[]; readonly tried?: string; readonly stuck?: string }
/** A line of the card file: a card, a refused answer, or the verdict of the second conversation on a card. */
export type CardLine = Card | { readonly cell: string; readonly depth: Depth; readonly void: string; readonly brain: string; readonly at_ms: number; readonly took_ms: number } | { readonly cell: string; readonly depth: Depth; readonly second: string; readonly same: boolean; readonly sameCompany?: boolean; readonly brain: string; readonly model?: string; readonly sessionId?: string; readonly at_ms: number; /** it was asked to prove the verdict wrong, so it is no measure of the rule */ readonly doubt?: true };
export interface TriageCell { readonly cell: string; readonly mark: string; /** the cause the machine gave */ readonly why: string; readonly back: number; readonly sensitive: boolean; /** row id → whether it is only a step of the preparation */ readonly rows: Readonly<Record<string, { readonly step: boolean }>> }
export interface TriagePorts {
  readonly now: () => number;
  /** D0: a verdict from facts alone, or null */ readonly machine: () => Look | null;
  /** one new conversation · `not`: companies that may not answer · `whole` false = the reader did not get to see all the code · null = nobody is free */
  readonly look: (depth: Exclude<Depth, 'D0'>, /** never asked */ not: readonly string[], /** a verdict it should prove wrong */ doubt?: Look, /** asked, in a new conversation, only when nobody else is there */ last?: readonly string[]) => Promise<{ readonly look: Look; readonly brain: string; readonly whole: boolean; readonly sessionId?: string; readonly model?: string } | null>;
  /** a file of main has one of these texts at this line, or close to it */ readonly line: (file: string, line: number, quotes: readonly string[]) => boolean; readonly onBoard: (cell: string) => boolean; /** who goes on after a verdict */ readonly bodies: Readonly<Record<string, string>>;
}

export const cardsPath = (root: string): string => join(root, 'loop-agents/grid/green-cards.jsonl');
export function readCards(root: string): CardLine[] { return existsSync(cardsPath(root)) ? readFileSync(cardsPath(root), 'utf8').split('\n').flatMap(l => { try { return l ? [JSON.parse(l) as CardLine] : []; } catch { return []; } }) : []; }
const write = (root: string, line: CardLine): void => { mkdirSync(dirname(cardsPath(root)), { recursive: true }); appendFileSync(cardsPath(root), `${JSON.stringify(line)}\n`); };
const plain = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** A card with an empty place is not kept. */
export function saveCard(root: string, card: Card): string | null {
  for (const k of ['cell', 'depth', 'verdict', 'why', 'next', 'body', 'brain', 'mark'] as const) if (!String(card[k] ?? '').trim()) return `the card has no «${k}»`;
  if (!card.at.length) return 'the card points at nothing'; if (!Number.isInteger(card.back) || typeof card.sensitive !== 'boolean') return 'the card does not say how often the cell came back, or whether it is sensitive';
  write(root, card); return null;
}

const DODGE = /못 ?잰|못 ?재|사람이 (?:봐야|정)|나중에|cannot (?:be )?(?:measure|judge|tell)|can't tell|needs? a (?:person|human)|human review|\blater\b/iu;
/** Why an answer does not count. The rules are those of the plan, 12-25 §5. */
export function voidWhy(l: Look, c: TriageCell, depth: Depth, whole: boolean, earlier: readonly CardLine[], p: Pick<TriagePorts, 'line' | 'onBoard'>): string | null {
  const why = (l.why ?? '').trim(), at = l.at ?? [], v = l.verdict as Verdict;
  if (!VERDICTS.includes(v)) return 'it names no verdict'; if (!why || !l.next?.trim()) return 'it says no ground or no next step';
  if ((v === 'person' || DODGE.test(why)) && !(l.tried?.trim() && l.stuck?.trim())) return 'it says somebody else or later, and not what was tried and where it stopped';
  const place = (a: string): boolean => { const row = /^goal:(\w+)$/u.exec(a)?.[1], file = /^([\w@./()[\]-]+\.\w+):(\d+)$/u.exec(a); return row ? (depth === 'D0' || depth === 'D1' || depth === 'D2') && (row === 'title' || !!c.rows[row]) : !!file && p.line(file[1]!, Number(file[2]), l.quotes ?? []); };
  const other = (a: string): boolean => /^#\d{3,6}$/u.test(a) || a !== c.cell && p.onBoard(a);
  if (!at.some(place) && !(v === 'close' && at.some(other)) && !(v === 'merge' && l.into)) return 'it points at no line that is there';
  if (v === 'close' && !at.some(a => other(a) || !a.startsWith('goal:') && place(a))) return 'it closes the cell without evidence outside of the goal'; if (v === 'merge' && (!l.into || l.into === c.cell || !p.onBoard(l.into))) return 'it names no other cell on the board';
  if (depth !== 'D0' && (plain(why) === plain(c.why) || plain(c.why).length > 20 && plain(why).includes(plain(c.why)) && plain(why).length < plain(c.why).length * 1.5)) return 'it repeats the cause the machine gave';
  if (v === 'rebuild' && !whole) return 'it says the product does not keep the promise without having seen all the code';
  if ((l.drops ?? []).some(r => !c.rows[r] || r.startsWith('C') && !c.rows[r]!.step)) return 'it makes the promise smaller';
  if (earlier.some(e => 'verdict' in e && e.verdict === v && plain(e.why) === plain(why))) return 'the cell came back with the same verdict for the same reason';
  return null;
}

/** What a brain or a rule did longer ago does not stop it today. */
export const DAY = 24 * 3_600_000;
export interface TriageNumbers { readonly verdicts: Readonly<Record<string, number>>; /** minutes of a look, by depth */ readonly minutes: Readonly<Record<string, number>>; /** looks and dodges of each brain */ readonly brains: Readonly<Record<string, { readonly looks: number; readonly dodged: number }>>; readonly second: { readonly read: number; readonly differ: number } }
export function triageNumbers(lines: readonly CardLine[], since = 0): TriageNumbers {
  const verdicts: Record<string, number> = {}, spent: Record<string, number[]> = {}, brains: Record<string, { looks: number; dodged: number }> = {}; let read = 0, differ = 0;
  for (const l of lines) {
    if (l.at_ms < since) continue; if ('second' in l) { if (l.doubt) continue; read++; if (!l.same) differ++; continue; }
    if ('verdict' in l) verdicts[l.verdict] = (verdicts[l.verdict] ?? 0) + 1; (spent[l.depth] ??= []).push(l.took_ms);
    if (l.brain !== 'machine') { const b = brains[l.brain] ??= { looks: 0, dodged: 0 }; b.looks++; if ('void' in l) b.dodged++; }
  }
  return { verdicts, minutes: Object.fromEntries(Object.entries(spent).map(([d, t]) => [d, Math.round(t.reduce((a, b) => a + b, 0) / t.length / 6000) / 10])), brains, second: { read, differ } };
}
export interface TriagePolicy { /** share of dodges above which a brain is not asked, after so many looks */ readonly dodge: number; readonly dodge_looks: number; /** one card of so many is judged again */ readonly second_every: number; /** share of other verdicts above which no new bundle starts, after so many */ readonly differ: number; readonly differ_reads: number }
/** Why no new bundle may start now. */
export function triageStops(n: TriageNumbers, policy: TriagePolicy): string | null { return n.second.read >= policy.differ_reads && n.second.differ / n.second.read > policy.differ ? `${n.second.differ} of ${n.second.read} second readings gave another verdict` : null; }

/** One cell, once through the graph. The answer is its card, or why there is none. */
export async function runGreenTriage(root: string, cell: TriageCell, p: TriagePorts, policy: TriagePolicy): Promise<{ readonly card?: Card; readonly why: string }> {
  const earlier = readCards(root), mine = earlier.filter(l => l.cell === cell.cell), tired = Object.entries(triageNumbers(earlier, p.now() - DAY).brains).filter(([, b]) => b.looks >= policy.dodge_looks && b.dodged / b.looks > policy.dodge).map(([brain]) => brain);
  let card: Card | undefined, why = '', dodges = 0, doubted: { look: Look; depth: Exclude<Depth, 'D0'>; brain: string; sessionId: string; model?: string; took: number } | undefined; const asked: string[] = []; let currentSession: string | undefined, currentModel: string | undefined;
  const keep = (l: Look, depth: Depth, brain: string, took: number, body = p.bodies[l.verdict!] ?? ''): string | null => {
    const sensitive = cell.sensitive && (['close', 'merge', 'words', 'split'].includes(l.verdict!) || !!l.drops?.length), made: Card = { cell: cell.cell, depth, verdict: l.verdict as Verdict, at: l.at ?? [], why: l.why ?? '', next: l.next ?? '', body: sensitive ? p.bodies.person ?? '' : body, back: cell.back, sensitive: cell.sensitive, brain, ...(brain !== 'machine' && currentSession ? { sessionId: currentSession, model: currentModel } : {}), at_ms: p.now(), took_ms: took, mark: cell.mark,
      ...(l.into ? { into: l.into } : {}), ...(l.drops?.length ? { drops: l.drops } : {}), ...(l.tried ? { tried: l.tried } : {}), ...(l.stuck ? { stuck: l.stuck } : {}) };
    const no = saveCard(root, made); if (!no) card = made; return no;
  };
  const said = (outcome: string): Awaited<ReturnType<InProcessHandler>> => ({ ok: true, outcome, result: {}, evidence: { why } });
  const read = (depth: Exclude<Depth, 'D0'>): InProcessHandler => async () => {
    const from = p.now(); let got: Awaited<ReturnType<TriagePorts['look']>>;
    // The next look is a new conversation; the dodge limit still excludes tired brains.
    try { got = await p.look(depth, tired, undefined, dodges || depth === 'D4' ? asked : []); } catch (e) { why = String(e instanceof Error ? e.message : e).slice(0, 200); return said('failed'); }
    if (!got) { why = 'no brain has room for a look'; return said('failed'); }
    if (!got.sessionId || !got.model || got.brain === 'unknown' || /glm/iu.test(`${got.brain} ${got.model}`)) { why = 'unknown reader conversation or model'; return said('failed'); }
    currentSession = got.sessionId; currentModel = got.model;
    asked.push(got.brain); const took = p.now() - from;
    if (!got.look.verdict && got.look.deeper?.trim()) { why = got.look.deeper.slice(0, 300); return said('deeper'); }
    // Which part of several promises is done is seen in the code: before that nobody splits a cell.
    if (got.look.verdict === 'split' && (depth === 'D1' || depth === 'D2')) { why = `it may be several promises: ${got.look.why ?? ''}`.slice(0, 300); return said('deeper'); }
    let no = voidWhy(got.look, cell, depth, got.whole, mine, p);
    // New work for a hand: first another conversation tries to show that it is not needed.
    if (!no && (got.look.verdict === 'rebuild' || got.look.verdict === 'split')) { doubted = { look: got.look, depth, brain: got.brain, sessionId: got.sessionId, model: got.model, took }; return said('doubt'); }
    no ??= keep(got.look, depth, got.brain, took); if (!no) return said('card');
    write(root, { cell: cell.cell, depth, void: no, brain: got.brain, at_ms: p.now(), took_ms: took }); why = no; return said(++dodges >= 2 ? 'person' : 'deeper');
  };
  const handlers: InProcessHandlerRegistry = {
    'green-triage-machine': async () => { const l = p.machine(); return said(l && !voidWhy(l, cell, 'D0', true, mine, p) && !keep(l, 'D0', 'machine', 0) ? 'card' : 'deeper'); },
    'green-triage-words': read('D1'), 'green-triage-terms': read('D2'), 'green-triage-code': read('D3'), 'green-triage-proof': read('D4'),
    'green-triage-doubt': async () => {
      const d = doubted!; let got: Awaited<ReturnType<TriagePorts['look']>>; try { got = await p.look(d.depth, tired, d.look, [d.brain]); } catch (e) { why = String(e instanceof Error ? e.message : e).slice(0, 200); return said('failed'); }
      if (!got) { why = 'no brain has room for a look'; return said('failed'); }
      if (!got.sessionId || !got.model || got.sessionId === d.sessionId || got.brain === 'unknown' || /glm/iu.test(`${got.brain} ${got.model}`)) { why = 'unknown or matching reader conversation'; return said('failed'); }
      currentSession = got.sessionId; currentModel = got.model;
      asked.push(got.brain); const l = got.look, wrong = l.verdict !== d.look.verdict && l.verdict && !voidWhy(l, cell, d.depth, got.whole, mine, p);
      write(root, { cell: cell.cell, depth: d.depth, second: l.verdict ?? 'none', same: !wrong, sameCompany: got.brain === d.brain, brain: got.brain, model: got.model, sessionId: got.sessionId, at_ms: p.now(), doubt: true });
      if (!wrong) { currentSession = d.sessionId; currentModel = d.model; }
      const no = wrong ? keep(l, d.depth, got.brain, d.took) : keep(d.look, d.depth, d.brain, d.took); if (no) { why = no; return said('failed'); } return said('card');
    },
    'green-triage-second': async () => {
      const n = readCards(root).filter(l => 'verdict' in l && l.brain !== 'machine').length; if (!card || card.brain === 'machine' || n % policy.second_every) return said('ok');
      const got = await p.look(card.depth as Exclude<Depth, 'D0'>, tired, undefined, [card.brain]).catch(() => null); if (!got?.look.verdict || !card.sessionId || !got.sessionId || !got.model || got.sessionId === card.sessionId || got.brain === 'unknown' || /glm/iu.test(`${got.brain} ${got.model}`)) return said('failed');
      write(root, { cell: cell.cell, depth: card.depth, second: got.look.verdict, same: got.look.verdict === card.verdict, sameCompany: got.brain === card.brain, brain: got.brain, model: got.model, sessionId: got.sessionId, at_ms: p.now() }); return said('ok');
    },
    'green-triage-person': async () => { const no = keep({ verdict: 'person', at: ['goal:title'], why: `no look could tell: ${why}`, next: 'DIRECTOR reads the cell' }, 'D4', 'machine', 0, p.bodies.person); if (no) { why = no; return said('failed'); } return said('ok'); },
  };
  const run = await runGraph(join(defaultGraphsDir(), 'units/grid/green-triage.yaml'), { quiet: true, deps: { root, inProcessHandlers: handlers } });
  return card ? { card, why: '' } : { why: why || `green-triage: ${run.status}` };
}
