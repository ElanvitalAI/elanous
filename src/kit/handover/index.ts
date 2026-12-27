// HANDOVER-ONE-SUBGRAPH. S: a fleet body, a child harness, a union member and a captain can all be cut in the middle of their work. C: each kind had its
// own way to save and go on, in its own place, and the captains had none. Q: how does any body hand over its work with the same promises?
// A: one subgraph (graphs/units/handover.yaml, handover@1) that every graph with bodies includes with its own ports, and one form of saved work.
// Observe = one row per handover and the run of the graph · judge = the exit · recover = `waits` is asked again, `fresh` begins again, `person` asks one.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { handoverNote, readHandoverNote, type HandoverFacts } from '../../worker/handover-note.js';

/** Where a piece of work stands. No secret, no server, no account: the note is cleaned when it is written and again when it is read. */
export interface SavedWork { readonly work: string; /** the commit the work began at */ readonly base: string; readonly head: string; /** who may write: the number of the lease */ readonly turn: number; readonly at: number; /** its body said it has stopped */ readonly stopped?: boolean; readonly note?: HandoverFacts }
/** The caller says where it is kept. */
export interface SavedStore { read(work: string): SavedWork | null; write(row: SavedWork): void }

const NAME = /^[\w-][\w.-]{0,159}$/u, SHA = /^[0-9a-f]{40}$/u;
const cleaned = (work: string, facts: HandoverFacts | undefined): HandoverFacts | undefined => {
  const text = facts && handoverNote(work, facts), note = text ? readHandoverNote(text, work) : null;
  if (!note) return undefined;
  const { v: _v, goal: _goal, ...rest } = note;
  return rest;
};
const wellFormed = (r: SavedWork | null | undefined, work: string): r is SavedWork =>
  !!r && r.work === work && NAME.test(work) && SHA.test(r.base) && SHA.test(r.head) && Number.isSafeInteger(r.turn) && r.turn >= 0 && Number.isFinite(r.at);

/** One small file for each piece of work. It appears whole or not at all. */
export function folderStore(dir: string): SavedStore {
  const at = (work: string): string => { if (!NAME.test(work)) throw new Error('handover: this name cannot be a file'); return join(dir, `${work}.json`); };
  return {
    read: work => { try { return JSON.parse(readFileSync(at(work), 'utf8')) as SavedWork; } catch { return null; } },
    write: row => { const file = at(row.work); mkdirSync(dir, { recursive: true }); writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(row), { mode: 0o600 }); renameSync(`${file}.${process.pid}.tmp`, file); },
  };
}

/** Keeps where the work stands. A body of an older turn comes too late, and so does one that had already said it stopped. */
export function saveWork(store: SavedStore, row: SavedWork): { readonly ok: true } | { readonly no: string } {
  if (!wellFormed(row, row.work)) return { no: 'this is no saved work' };
  const was = store.read(row.work);
  if (wellFormed(was, row.work)) {
    if (was.turn > row.turn) return { no: `turn ${row.turn} is over, turn ${was.turn} has the work` };
    if (was.turn === row.turn && was.stopped && !row.stopped) return { no: 'its body had stopped' };
  }
  const { note, ...rest } = row, kept = cleaned(row.work, note);
  store.write({ ...rest, ...(kept ? { note: kept } : {}) });
  return { ok: true };
}

/** Where the next body goes on, or null = from the beginning. `after` = git merge-base --is-ancestor. */
export function savedFor(store: SavedStore, ask: { readonly work: string; readonly base: string }, after: (base: string, head: string) => boolean): SavedWork | null {
  const row = store.read(ask.work);
  if (!wellFormed(row, ask.work) || row.base !== ask.base || row.head === row.base || !after(ask.base, row.head)) return null;
  const { note, ...rest } = row, kept = cleaned(ask.work, note);
  return { ...rest, ...(kept ? { note: kept } : {}) };
}

type May<T> = T | Promise<T>;
export type HandoverExit = 'moved' | 'waits' | 'fresh' | 'person';
export interface Leaving { readonly why: string; /** ms, when that was first known */ readonly since: number; readonly secondsLeft?: number; /** how often this work was handed over before */ readonly moves?: number }
/** What the unit is given. Every port gets it, so a port keeps nothing between two steps and one run can hand over many pieces of work. */
export interface HandoverAsk { readonly work: string; readonly saved: SavedWork | null; readonly leaving: Leaving; readonly turn: number }
export interface HandoverResult { /** false = another run had it already */ readonly mine: boolean; readonly turn?: number; readonly from?: string; /** false = it begins again */ readonly resumed: boolean; /** from the notice to the start */ readonly ms: number; readonly why: string }
export interface HandoverRow extends HandoverResult { readonly work: string; readonly exit: HandoverExit }
/** `P` goes through the ledger of the run, so it is plain data. */
export interface HandoverPorts<P = unknown> {
  readonly now: () => number;
  /** A step that is never cut: a payment, a deletion. Its name, or null. */ readonly midStep?: (ask: HandoverAsk) => May<string | null>;
  /** Something newer than `ask.saved`, checked with `savedFor` · absent = what was given stands. */ readonly save?: (ask: HandoverAsk) => May<SavedWork | null>;
  /** Does HQ hold that commit? */ readonly receive: (saved: SavedWork, ask: HandoverAsk) => May<boolean>;
  /** Is the old body really over? Its own word, its machine is off, or nothing of it runs any more. */ readonly ended: (ask: HandoverAsk) => May<boolean>;
  /** A free place, held for this work · null = none now. */ readonly place: (saved: SavedWork, ask: HandoverAsk) => May<P | null>;
  /** Takes the work for the next body, for a limited time: the new turn · null = another run has it. */ readonly own: (ask: HandoverAsk) => May<number | null>;
  /** true = it runs · a text = it did not start, and why. */ readonly start: (place: P, saved: SavedWork, turn: number, ask: HandoverAsk) => May<true | string>;
  /** Gives back a place that is not used. */ readonly letGo?: (place: P, ask: HandoverAsk) => May<void>;
  readonly record: (row: HandoverRow) => May<void>;
}
interface Said { readonly outcome: string; readonly exit?: HandoverExit; readonly why?: string; readonly saved?: SavedWork | null; readonly place?: unknown; readonly turn?: number; readonly mine?: boolean }

/** The handlers of handover@1 for one graph: `runGraph(graph, { deps: { root, inProcessHandlers: { ...own, ...handoverHandlers(ports) } } })`. */
export function handoverHandlers<P>(ports: HandoverPorts<P>): InProcessHandlerRegistry {
  const step = (name: string, f: (ask: HandoverAsk, was: (node: string) => Said | undefined, ctx: InProcessHandlerContext) => Promise<Said>): InProcessHandler => async ctx => {
    const ask = ctx.input as HandoverAsk, was = (node: string) => (ctx.outputs[node] as { result?: Said } | undefined)?.result;
    let said: Said;
    // Before the start an error is «not now». In the start nobody knows, so nothing is started a second time.
    try { said = await f(ask, was, ctx); } catch (e) { said = { outcome: 'end', exit: name === 'start' ? 'person' : 'waits', why: `${name === 'start' ? 'it is not known whether the next body started' : `«${name}» could not be done now`}: ${String(e).slice(0, 200)}` }; }
    return { ok: true, outcome: said.outcome, result: said as unknown as Record<string, unknown>, evidence: { work: ask?.work ?? null } };
  };
  const end = (exit: HandoverExit, why: string, more: Partial<Said> = {}): Said => ({ outcome: 'end', exit, why, ...more });
  return {
    'handover-notice': step('notice', async (ask, _was, ctx) => {
      if (!NAME.test(ask.work) || !Number.isSafeInteger(ask.turn) || typeof ask.leaving?.why !== 'string' || !Number.isFinite(ask.leaving.since)) return end('person', 'the caller did not say which work leaves, why, since when and at which turn');
      const most = ctx.nodeInput as { moves_max: number; wait_hours_max: number }, mid = await ports.midStep?.(ask) ?? null;
      if (mid) return end('waits', `in the middle of a step that is not cut: ${mid}`);
      if ((ask.leaving.moves ?? 0) >= most.moves_max) return end('person', `it was handed over ${ask.leaving.moves} times`);
      return ports.now() - ask.leaving.since >= most.wait_hours_max * 3_600_000 ? end('person', `it has waited ${most.wait_hours_max} hours for its next body`) : { outcome: 'ok' };
    }),
    'handover-save': step('save', async ask => { const saved = ports.save ? await ports.save(ask) : ask.saved; return wellFormed(saved && { ...saved, work: ask.work }, ask.work) ? { outcome: 'ok', saved: { ...saved!, work: ask.work } } : { outcome: 'none', saved: null }; }),
    'handover-receive': step('receive', async (ask, was) => await ports.receive(was('save')!.saved!, ask) ? { outcome: 'ok' } : end('waits', 'HQ does not have its commit yet')),
    'handover-ended': step('ended', async (ask, was) => await ports.ended(ask) ? { outcome: was('save')!.saved ? 'ok' : 'none' } : end('waits', 'the old body may still work')),
    'handover-place': step('place', async (ask, was) => { const place = await ports.place(was('save')!.saved!, ask); return place === null ? end('waits', 'no place is free') : { outcome: 'ok', place }; }),
    'handover-own': step('own', async (ask, was) => {
      const turn = await ports.own(ask), saved = was('save')!.saved;
      if (turn === null || turn <= ask.turn) return end('moved', 'another run has it', { mine: false });
      return saved ? { outcome: 'ok', turn } : { outcome: 'none', exit: 'fresh', why: 'nothing was saved', turn };
    }),
    'handover-start': step('start', async (ask, was) => { const r = await ports.start(was('place')!.place as P, was('save')!.saved!, was('own')!.turn!, ask); return r === true ? { outcome: 'ok', exit: 'moved' } : end('waits', `the next body did not start: ${r.slice(0, 200)}`); }),
    'handover-close': async ctx => {
      const ask = ctx.input as HandoverAsk, was = (node: string) => (ctx.outputs[node] as { result?: Said } | undefined)?.result, last = [...STEPS].reverse().map(was).find(x => x?.exit);
      const exit = last?.exit ?? 'waits', started = was('start')?.outcome === 'ok', place = was('place')?.place, saved = was('save')?.saved, turn = was('own')?.turn; let why = last?.why ?? ask.leaving.why;
      // A start that is not known keeps its place: the body may be there.
      if (place !== undefined && !started && exit !== 'person') try { await ports.letGo?.(place as P, ask); } catch (e) { why += ` · its place was not given back: ${String(e).slice(0, 100)}`; }
      const result: HandoverResult = { mine: last?.mine ?? true, ...(turn === undefined ? {} : { turn }), ...(saved ? { from: saved.head } : {}), resumed: started, ms: ports.now() - (ask.leaving?.since ?? ports.now()), why };
      try { await ports.record({ work: ask.work, exit, ...result }); } catch (e) { return { ok: true, outcome: exit, result: { ...result }, evidence: { work: ask.work, notWritten: String(e).slice(0, 200) } }; }
      return { ok: true, outcome: exit, result: { ...result }, evidence: { work: ask.work } };
    },
  };
}
const STEPS = ['notice', 'save', 'receive', 'ended', 'place', 'own', 'start'] as const;

export {
  answerPersonWait,
  enterPersonWait,
  personWaitFolderStore,
  resumePersonWait,
  type EnterPersonWaitInput,
  type PersonWaitRecord,
  type PersonWaitStatus,
  type PersonWaitStore,
  type ResumePersonWaitPorts,
  type ResumePersonWaitResult,
} from './person-wait.js';

/** Of a graph that includes the unit without saying how its bodies are moved: nothing happens, and it says so. */
export const unboundHandover: InProcessHandlerRegistry = handoverHandlers({ now: Date.now, midStep: () => { throw new Error('this graph has not said how its bodies are moved'); },
  receive: () => false, ended: () => false, place: () => null, own: () => null, start: () => 'nothing is bound', record: () => {} });
