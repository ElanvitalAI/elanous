// GREEN-VERIFY (graph green-verify@1): the way of a yellow cell by its scene. S: one scene proof and two readings sign a cell (../cell-proof), and the commands
// that measure and read are there. C: somebody had to start them for each cell. Q: who takes the next cell, on which server, and what happens when that
// server goes away? A: each round takes in what the doors answered, opens doors for the next cells on servers (no brain there) and lets HQ read what is
// proven. The sealed store is the truth; the book here only knows which doors stand open and how often a cell was tried.
// Observe = the book and the line of the round · judge = the store's own rules (proofHolds, the readings) · recover = a door that is silent or gone counts as one
// try of its cells and the next one opens on another server; a cell that nobody can measure goes to the list for a person with its cause.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { defaultGraphsDir } from '../../self-implement/graphs-dir.js';
import type { DoorAnswer } from '../cell-proof/door.js';
import { asksForRun, type ProofState } from '../cell-proof/index.js';
import type { ChunkOutcome } from './green-command-types.js';

export interface VerifyCell { readonly cell: string; /** hash of the promise as it stands on the board */ readonly promise: string; readonly organ: string; readonly state: ProofState; /** what is known about it: with another mark a cell set aside is looked at again */ readonly mark?: string; /** something else comes before its measuring (./green-needs.ts) */ readonly first?: true; /** signed without a new run: it goes before every other cell, the oldest first */ readonly lent?: true; /** the landings bound to it: with another one it is a new question */ readonly landings?: string;
  /** the last round the judge finished, and what it said about this cell in it · '' = it did not name the cell (loop-agents/judge-butler/last-tick.json) */ readonly judge?: { readonly at: number; readonly why: string } }
export type DoorSaid = 'runs' | { readonly lines: readonly unknown[]; /** the door did not come to its end */ readonly cut?: string };
export interface VerifyPorts {
  readonly now: () => number;
  /** yellow cells of this way, the nearest to done first */ readonly cells: () => readonly VerifyCell[] | Promise<readonly VerifyCell[]>;
  /** cells another program of ours proves or reads now: no door opens for them here */ readonly elsewhere: () => readonly string[];
  /** servers a proving door may open on, the best first · `rest`: servers that just failed whole doors, to be given back and left out */ readonly hosts: (rest: readonly string[]) => readonly string[] | Promise<readonly string[]>;
  readonly prove: (id: string, host: string, cells: readonly string[], limitMs: number) => void;
  readonly read: (id: string, cell: string, limitMs: number) => void;
  /** cells for which the judge waits for a clear review of their landings (./cell-reviews.ts) · opens one review of the whole cell on today's main */ readonly reviews?: { readonly waits: () => readonly string[]; /** the judge asks for one more review on this state of the code · '' = no */ readonly again?: (cell: string) => string; readonly open: (id: string, cell: string, limitMs: number) => void };
  readonly said: (id: string) => DoorSaid;
  /** the one door into the sealed store */ readonly record: (lines: readonly unknown[]) => readonly DoorAnswer[];
}
export interface VerifyPolicy { /** proving doors at the same time · 0 = no new door of any kind */ readonly doors: number; /** why there is no new door */ readonly shut?: string; readonly cells: number; readonly readers: number; /** reviews of a cell on main at the same time · absent = none */ readonly reviews?: number; readonly attempts: number; /** the longest time of a proving door, and its time for each cell */ readonly doorMs: number; readonly cellMs: number; readonly readMs: number; /** a cell set aside is looked at again after so long */ readonly asideMs: number; /** a host whose whole door could not receive main is given back quickly */ readonly hostRestMs?: number }
interface Door { readonly id: string; readonly kind: 'prove' | 'read' | 'review'; readonly host: string; readonly cells: readonly string[]; readonly at: number; readonly limitMs: number; /** a reading: the question of the cell when the door opened */ readonly asked?: string }
interface Tried { readonly promise: string; n: number; why: string; hosts: string[]; at: number; /** servers that could not answer for a reason of their own, and when: not a try of the cell */ away?: Record<string, number>; /** how often that happened */ lost?: number }
export interface VerifyBook { count: number; doors: Door[]; /** the last review of a cell on main, and when it may be asked for again */ reviews?: Record<string, { key: string; at: number; clear: boolean; why: string; until: number }>; tries: Record<string, Tried>; aside: Record<string, { promise: string; why: string; at: number; mark?: string }>; /** doors that ended, for the step of the canary */ outcomes: ChunkOutcome[]; said?: string;
  /** proven cells that wait for a reading: how many, and since when some did without a break. The silence watch reads it (UNREAD-PROOFS-RAISE-AN-ALARM) */ unread?: { readonly n: number; readonly since: number };
  /** readings that passed and are stored, but whose follow-up cell the board refuses: why, and since when */ followUps?: Record<string, { why: string; since: number; at: number }>;
  /** servers that failed half a door or more for a reason of their own: no door there for a while */ rests?: Record<string, { at: number; why: string }>;
  /** cells whose reading was stored: what was known about them when their door opened. When the next look finds the same question again, that reading brought nothing */ readings?: Record<string, string>;
  /** cells that stand proven and read: since when, and what the judge said about them after that for another reason than its own waiting */ unsigned?: Record<string, { key: string; since: number; no?: string }>;
  /** cells the judge refused while they stood proven and read: something else holds them, so a new proof alone signs nothing. Measured again later each time */ held?: Record<string, { key: string; n: number; at: number; why?: string }>;
  /** cells whose scene was red on main at the last run, in a book of their own: neither reason to wait takes the other away */ red?: Record<string, { key: string; n: number; at: number }> }
export interface VerifyLine { readonly proving: number; readonly reading: number; /** reviews of a cell on main that run now */ readonly reviewing?: number; readonly proved: number; readonly read: number; readonly setAside: number; readonly why: string; /** cells that wait because something other than their proof holds them · servers that rest */ readonly held?: number; readonly resting?: readonly string[] }

const FOLLOW_UPS = 5; // not-policy: each one is a write of the whole board
/** What the board said to follow-up cells that were made wrong (12-27 to 12-30), or refused since no cell is made of a gap (12-31): the cell was proven and read well, and was set aside for it. */
const OUR_FOLLOW_UP = /잘못된 종류: code|principles-lint core-edge-proof @cell-door · FU-EDGE-|machine-cell-says-its-fault @cell-add · FU-EDGE-/u;
const KEEP = 400;   // not-policy: ended doors the book remembers for the step
export const verifyBookPath = (root: string): string => join(root, 'loop-agents/grid/green-verify.json');
export function readVerifyBook(root: string): VerifyBook {
  try { return JSON.parse(readFileSync(verifyBookPath(root), 'utf8')) as VerifyBook; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { count: 0, doors: [], tries: {}, aside: {}, outcomes: [] }; throw e; }
}

const SAME = /the build breaks without the change|cannot be taken back alone/u;
/** What a server says when it cannot measure for a reason of its own (cell-proof/prove.ts): another server can. 12-26: 69 of 200 answers of the doors were the
 *  first one, from three servers whose copy of main was old, and each counted as a try of its cell: after three the cell stood aside for a day. */
export const AWAY = /a commit of the ask is not on this server|no folder could be made for the runs|main could not be laid out|this server lacks what the scene needs/u;
/** Of those, the one that is about a single scene: the server has no browser, say, and measures every other cell. It is no reason for the server to rest. */
const LACKS = /this server lacks what the scene needs/u;
/** What the judge says when it has not judged the cell yet, or asks for the very measuring this way gives (judge-butler: facts not read, the signing time of its round used up,
 *  a proof older than main). Such a word holds nothing: the judge that cannot finish its round is not a fault of the cell (12-26: 1,477 cells «Waiting for PR facts»). */
const JUDGE_WAITS = /^Waiting for PR facts|서명 예산 소진|sign budget|measure it again/u;
/** A review with this end would end the same way tomorrow: the cell belongs to a person, or it does not fit. After any other end without a review it is asked again sooner. */
const NOT_FOR_US = /refused security-4|refused customer|declared security|too large|a person reads/u;
const AGAIN = ' again on ';   // one more review of a cell, for one state of its code
const LOST = 3;           // not-policy: so many times the tries of a cell servers may fail it for their own reasons before a person is told
/** How long a cell that something else holds waits for its next measuring: twice as long each time, a day at most. */
export const heldWait = (n: number, p: Pick<VerifyPolicy, 'doorMs' | 'asideMs'>): number => Math.min(p.asideMs, p.doorMs * 2 ** Math.max(0, n - 1));
/** Its scene was red on main and is not due yet. A change of the scene itself is a new question; a change of the files that all scenes share is none. */
export const redRests = (book: VerifyBook, cell: string, state: ProofState, now: number, p: Pick<VerifyPolicy, 'doorMs' | 'asideMs'>): boolean => {
  const r = book.red?.[cell]; return !!r && now - r.at < heldWait(r.n, p) && !(state.state === 'refused' && state.why.includes('the scene changed after'));
};
/** One round. A fault in one door is a try of its cells and never ends the round; a book that cannot be read opens nothing. */
export async function runGreenVerify(root: string, p: VerifyPorts, policy: VerifyPolicy): Promise<VerifyLine> {
  const path = verifyBookPath(root), book = readVerifyBook(root), now = p.now();
  const save = (): void => { mkdirSync(join(root, 'loop-agents/grid'), { recursive: true }); writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(book)); renameSync(`${path}.${process.pid}.tmp`, path); };
  const settled = new Set<string>();   // stored in this round: the states above are from before
  let cells = new Map<string, VerifyCell>(), proved = 0, read = 0, why = '';
  const short = (e: unknown): string => String(e instanceof Error ? e.message : e).split('\n')[0]!.slice(0, 200);
  /** One more try that brought nothing. After the last one the cell waits for a person, with the cause. */
  const failed = (cell: string, host: string, cause: string): boolean => {
    const c = cells.get(cell); if (!c) return false;   // green or gone meanwhile
    const was = book.tries[cell], t: Tried = was?.promise === c.promise ? was : { promise: c.promise, n: 0, why: '', hosts: [], at: now };
    t.n++; t.why = cause; t.at = now; if (host && !t.hosts.includes(host)) t.hosts.push(host); book.tries[cell] = t;
    // Two servers that say the same thing about the code say what every other one will say.
    const same = SAME.test(cause) && t.n > 1; if (t.n < policy.attempts && !same) return false;
    aside(cell, `${t.n} tries: ${cause}`); return true;
  };
  /** The server could not answer, the cell was not tried: another server is asked, and this one again after the time of a door. */
  const away = (cell: string, host: string, cause: string): boolean => {
    const c = cells.get(cell); if (!c) return false;
    const was = book.tries[cell], t: Tried = was?.promise === c.promise ? was : { promise: c.promise, n: 0, why: '', hosts: [], at: now };
    if (host) (t.away ??= {})[host] = now; t.lost = (t.lost ?? 0) + 1; t.why = cause; t.at = now; book.tries[cell] = t;
    if (t.lost < policy.attempts * LOST) return false;
    aside(cell, `${t.lost} times a server gave no answer: ${cause}`); return true;
  };
  const asksToRead = (c: VerifyCell): boolean => c.state.state === 'waits' && c.state.next === 'read';
  const question = (c: VerifyCell): string => `${key(c)} ${c.mark ?? ''} ${c.state.state === 'waits' || c.state.state === 'refused' && c.state.next ? c.state.why : ''}`;
  const key = (c: VerifyCell): string => `${c.promise} ${c.landings ?? ''}`;
  const aside = (cell: string, cause: string): void => { const c = cells.get(cell); if (!c) return; book.aside[cell] = { promise: c.promise, why: cause, at: now }; delete book.tries[cell]; };
  const store = (line: unknown): string | null => { try { const a = p.record([line])[0]; if (a?.stored && a.followUp) (book.followUps ??= {})[a.cell] = { why: a.followUp.slice(0, 200), since: book.followUps?.[a.cell]?.since ?? now, at: now }; return a?.stored ? null : a?.why ?? 'the store said nothing'; } catch (e) { return short(e); } };   // not-policy: length of one cause
  /** A reading that passed is stored, and only its follow-up cell is missing: it is asked for again, a few a round, the one that waits longest first. No reader is asked. */
  const followUps = (): void => {
    const open = book.followUps ??= {}, wants = [...cells.values()].filter(c => c.state.state === 'refused' && c.state.followUp).map(c => c.cell);
    for (const cell of Object.keys(open)) if (!wants.includes(cell)) delete open[cell];
    for (const cell of wants.sort((a, b) => (open[a]?.at ?? 0) - (open[b]?.at ?? 0)).slice(0, FOLLOW_UPS)) { const no = store({ kind: 'follow-up', cell }); if (no) open[cell] = { why: no.slice(0, 200), since: open[cell]?.since ?? now, at: now }; else { delete open[cell]; settled.add(cell); } }   // not-policy: length of one cause
  };

  const look = async (): Promise<void> => {
    cells = new Map((await p.cells()).map(c => [c.cell, c]));
    for (const at of [book.aside, book.tries]) for (const [cell, a] of Object.entries(at)) if (OUR_FOLLOW_UP.test(a.why)) delete at[cell];   // back by themselves: they are read again
    for (const [cell, a] of Object.entries(book.aside)) {
      const c = cells.get(cell), mark = c?.mark; if (c?.promise !== a.promise || now - a.at > policy.asideMs || a.mark !== undefined && mark !== undefined && mark !== a.mark) delete book.aside[cell];
      else if (mark !== undefined) a.mark ??= mark;   // the first look after it was set aside: what the store says about that try is in it
    }
    for (const [cell, t] of Object.entries(book.tries)) if (cells.get(cell)?.promise !== t.promise) delete book.tries[cell];
    // A cell stood proven and read, and the judge named it after that and said no for another reason (a hold, a finding, a real device, a person, a missing receipt).
    // When main moves under it, a new proof would bring it back to the same no. It is measured again later each time, and at once when its promise or its landings change.
    // A cell the judge has not come to, or only told to be measured, is not held: it is measured again at once.
    const unsigned = book.unsigned ??= {}, held = book.held ??= {};
    for (const [cell, h] of Object.entries(held)) { const c = cells.get(cell); if (!c || key(c) !== h.key) delete held[cell]; }
    for (const [cell, r] of Object.entries(book.red ??= {})) { const c = cells.get(cell); if (!c || key(c) !== r.key) delete book.red[cell]; }
    for (const [cell, u] of Object.entries(unsigned)) {
      const c = cells.get(cell); if (c && key(c) === u.key && c.state.state === 'accepted') continue;
      if (c && key(c) === u.key && u.no) held[cell] = { key: u.key, n: (held[cell]?.n ?? 0) + 1, at: now, why: u.no };
      delete unsigned[cell];
    }
    for (const c of cells.values()) if (c.state.state === 'accepted' && !c.lent) {
      const was = unsigned[c.cell], u = was?.key === key(c) ? was : { key: key(c), since: now }; unsigned[c.cell] = u;
      // The newest finished round of the judge counts: when it only waits now, or names the cell no more, the older no is gone.
      if (c.judge && c.judge.at > u.since) { if (c.judge.why && !JUDGE_WAITS.test(c.judge.why)) u.no = c.judge.why.slice(0, 200); else delete u.no; }   // not-policy: length of one cause
    }
    // 12-29: three cells were read about 40 times an hour for a day, each time with the same answer, and no other cell was read. A reading that is stored and leaves the cell with the same
    // question counts as a try: after the last one the cell stands aside like any other, until something about it changes.
    for (const [cell, was] of Object.entries(book.readings ??= {})) {
      const c = cells.get(cell); delete book.readings[cell];
      if (c && asksToRead(c) && question(c) === was) failed(cell, '', `a reading was stored and the cell asks the same again: ${c.state.state === 'waits' ? c.state.why : ''}`); else delete book.tries[cell];
    }
    for (const [host, r] of Object.entries(book.rests ??= {})) if (now - r.at > (policy.hostRestMs ?? policy.doorMs)) delete book.rests[host];
  };
  /** The command stores its record itself, and the judge reads it there. The book only knows when the cell may be asked about again. */
  const askedOn = (cell: string): string => { const on = p.reviews?.again?.(cell); return on ? `${AGAIN}${on}` : ''; };
  const reviewed = (cell: string, said: Exclude<DoorSaid, 'runs'>): void => {
    const c = cells.get(cell); if (!c) return;
    const line = said.lines.at(-1) as { reviewed?: boolean; clear?: boolean; reasons?: readonly string[]; failureReason?: string } | undefined, why = line?.clear ? 'clear' : (line?.reasons?.join(' / ') || line?.failureReason || said.cut || 'it gave no answer').slice(0, 200);   // not-policy: length of one cause
    (book.reviews ??= {})[cell] = { key: `${key(c)}${askedOn(cell)}`, at: now, clear: line?.clear === true, why, until: now + (line?.reviewed === true || NOT_FOR_US.test(why) ? policy.asideMs : policy.doorMs) };
  };
  /** 12-30: 416 runs in a day measured a scene again that was red on main, 321 of them brought the same line: each change of a busy file asked for a new one. It waits twice as long each time. */
  const redOnMain = (cell: string, red: boolean): void => {
    const c = cells.get(cell), all = book.red ??= {}, was = all[cell];
    if (c && red) all[cell] = { key: key(c), n: (was?.key === key(c) ? was.n : 0) + 1, at: now }; else delete all[cell];
  };
  const collect = (): void => {
    for (const door of [...book.doors]) {
      let said: DoorSaid; try { said = p.said(door.id); } catch (e) { said = { lines: [], cut: short(e) }; }
      const over = now - door.at > door.limitMs;
      if (said === 'runs') { if (!over) continue; said = { lines: [], cut: 'it said nothing for too long' }; }
      if (door.kind === 'review') { reviewed(door.cells[0]!, said); book.doors = book.doors.filter(d => d.id !== door.id); save(); continue; }
      const lines = new Map(said.lines.map(l => [String((l as { cell?: unknown } | null)?.cell ?? ''), l as { ask?: unknown; cause?: string; outcome?: string }])), cut = said.cut ?? 'the door gave no answer for it', done: string[] = [], lost: string[] = [];
      /** A door that proves gave no line, or the server said that it cannot: that is the server's doing. A reading is made at HQ and stays a try. */
      const gone = (cell: string, cause: string): void => { if (!LACKS.test(cause)) lost.push(cell); if (away(cell, door.host, cause)) done.push(cell); };
      for (const cell of door.cells) {
        const line = lines.get(cell); if (!line) { if (door.kind === 'prove') gone(cell, cut); else if (failed(cell, door.host, cut)) done.push(cell); continue; }
        if (door.kind === 'prove' && line.outcome === 'cannot-measure' && AWAY.test(line.cause ?? '')) { gone(cell, line.cause!); continue; }   // nothing is stored: the server measured nothing
        if (door.kind === 'prove' && line.ask === null) { aside(cell, line.cause ?? 'no ask'); done.push(cell); continue; }
        // HQ knows which server it asked; what the line says about it does not count.
        const no = store(door.kind === 'prove' ? { ...line, kind: 'proof', host: door.host } : line);
        if (no) { if (failed(cell, door.host, no)) done.push(cell); continue; }
        if (door.kind === 'prove' && line.outcome === 'cannot-measure') { failed(cell, door.host, line.cause ?? 'cannot measure'); done.push(cell); continue; }   // the server answered: the cell needs another way, and nothing was lost
        settled.add(cell); done.push(cell); if (door.kind === 'prove') { delete book.tries[cell]; proved++; redOnMain(cell, line.outcome === 'main-red'); } else { const c = cells.get(cell); if (c) (book.readings ??= {})[cell] = door.asked ?? question(c); read++; }
      }
      book.doors = book.doors.filter(d => d.id !== door.id);
      // Half of a door or more lost by the server itself: its copy of main is old, or it is going away. It rests for the time of a door, and its seat goes back.
      if (door.kind === 'prove' && door.host && lost.length * 2 >= door.cells.length) (book.rests ??= {})[door.host] = { at: now, why: book.tries[lost[0]!]?.why ?? cut };
      if (door.kind === 'prove') { book.outcomes.push({ batch: door.id, endedAt: now, cells: door.cells, finished: done, proposed: [], stamped: [], false: [], unmeasured: door.cells.filter(c => !done.includes(c)), money: 0 }); book.outcomes = book.outcomes.slice(-KEEP); }
      save();
    }
  };
  /** In the book first: a door of which nobody knows whether it opened counts as opened. */
  const open = (kind: Door['kind'], host: string, names: readonly string[], start: (id: string, limitMs: number) => void): void => {
    const limitMs = kind !== 'prove' ? policy.readMs : Math.min(policy.doorMs, policy.cellMs * (names.length + 1)), door: Door = { id: `green-${kind}-${++book.count}`, kind, host, cells: names, at: now, limitMs, ...(kind === 'read' && cells.get(names[0]!) ? { asked: question(cells.get(names[0]!)!) } : {}) }; book.doors.push(door); save();
    try { start(door.id, limitMs); } catch (e) { book.doors = book.doors.filter(d => d !== door); for (const c of names) if (kind === 'prove') away(c, host, `the door did not open: ${short(e)}`); else if (kind === 'read') failed(c, host, `the door did not open: ${short(e)}`); else reviewed(c, { lines: [], cut: `the door did not open: ${short(e)}` }); save(); }
  };
  const free = (want: 'prove' | 'read'): VerifyCell[] => {
    const busy = new Set([...book.doors.flatMap(d => d.cells), ...p.elsewhere()]), next = (s: ProofState): string | undefined => asksForRun(s) ? 'prove' : s.state === 'waits' ? s.next : undefined;
    const waits = (c: VerifyCell): boolean => { const h = want === 'prove' ? book.held?.[c.cell] : undefined; return !!h && now - h.at < heldWait(h.n, policy) || want === 'prove' && redRests(book, c.cell, c.state, now, policy); };
    return [...cells.values()].filter(c => !c.first && next(c.state) === want && !busy.has(c.cell) && !settled.has(c.cell) && !book.aside[c.cell] && !waits(c));
  };
  const prove = async (): Promise<void> => {
    const at = book.doors.filter(d => d.kind === 'prove'); let room = policy.doors - at.length; if (room <= 0) { if (!policy.doors) why ||= policy.shut ?? 'no new door'; return; }
    const waiting = free('prove'); if (!waiting.length) { why ||= 'no cell is left to prove'; return; }
    const resting = Object.keys(book.rests ?? {}), hosts = (await p.hosts(resting)).filter(h => !resting.includes(h) && !at.some(d => d.host === h)); if (!hosts.length) { why ||= resting.length ? `no server has room (${resting.length} rest: ${book.rests![resting[0]!]!.why})` : 'no server has room'; return; }
    for (const host of hosts) {
      if (room <= 0) break;
      // A server that could not measure a cell is not asked about it again. The cells of one organ first, they share most of their files; then others, so that a server never stands with one cell while hundreds wait. Signatures on loan have three hours and go by themselves.
      const can = waiting.filter(c => { const t = book.tries[c.cell]; return !t?.hosts.includes(host) && !(t?.away?.[host] !== undefined && now - t.away[host]! < policy.doorMs); }), first = can[0]; if (!first) continue;
      const same = can.filter(c => !!c.lent === !!first.lent), names = (first.lent ? same : [...same.filter(c => c.organ === first.organ), ...same.filter(c => c.organ !== first.organ)]).slice(0, policy.cells).map(c => c.cell); waiting.splice(0, waiting.length, ...waiting.filter(c => !names.includes(c.cell)));
      open('prove', host, names, (id, ms) => p.prove(id, host, names, ms)); room--;
    }
  };
  const readings = (): void => {
    const n = free('read').length; if (n) book.unread = { n, since: book.unread?.since ?? now }; else delete book.unread;
    if (!policy.doors) return;
    // A scene nobody has read yet goes before a second reading of one that was refused (12-30: 65 of 86 readings in two hours were such, and new proofs grew old meanwhile).
    const isNew = (c: VerifyCell): boolean => c.state.state === 'waits' && c.state.unread === true, waiting = free('read');
    for (const c of [...waiting.filter(isNew), ...waiting.filter(c => !isNew(c))].slice(0, Math.max(0, policy.readers - book.doors.filter(d => d.kind === 'read').length))) open('read', '', [c.cell], (id, ms) => p.read(id, c.cell, ms));
  };

  /** A cell stands proven and read, and the judge only misses a clear review of its landings: old findings may be gone from main, or nobody ever finished a review.
   *  One review of the whole cell on today's main answers each of them (12-30: 35 of 133 cells that passed their reading stood here, and the last such review was of 12-25). */
  const reviews = (): void => {
    if (!p.reviews || !policy.doors) return;
    const open_ = book.doors.filter(d => d.kind === 'review'), room = (policy.reviews ?? 0) - open_.length; if (room <= 0) return;
    const busy = new Set(book.doors.flatMap(d => d.cells)), waits = p.reviews.waits();
    for (const cell of waits.filter(id => { const c = cells.get(id), was = book.reviews?.[id]; const on = askedOn(id); return c?.state.state === 'accepted' && !busy.has(id) && !(now < (was?.until ?? 0) && (on ? was!.key === `${key(c)}${on}` : was!.key.split(AGAIN)[0] === key(c))); }).slice(0, room)) open('review', '', [cell], (id, ms) => p.reviews!.open(id, cell, ms));
  };

  const step = (run: () => void | Promise<void>): InProcessHandler => async () => {
    try { await run(); return { ok: true, outcome: 'ok', result: {} }; } catch (e) { why = short(e); return { ok: true, outcome: 'failed', result: {}, evidence: { why } }; }
  };
  const handlers: InProcessHandlerRegistry = { 'green-verify-look': step(look), 'green-verify-collect': step(() => { followUps(); collect(); }), 'green-verify-prove': step(prove), 'green-verify-read': step(() => { readings(); reviews(); }), 'green-verify-say': step(() => { const w = Object.entries(book.followUps ?? {}); if (w.length) why = [`${w.length} good readings wait for a follow-up cell: ${w[0]![1].why}`, why].filter(Boolean).join(' · '); book.said = why; save(); }) };
  const run = await runGraph(join(defaultGraphsDir(), 'units/grid/green-verify.yaml'), { quiet: true, deps: { root, inProcessHandlers: handlers } });
  if (run.status !== 'done') throw new Error(why || `green-verify: ${run.status}`);
  const heldNow = Object.entries(book.held ?? {}).filter(([, h]) => now - h.at < heldWait(h.n, policy)).length, resting = Object.keys(book.rests ?? {});
  return { proving: book.doors.filter(d => d.kind === 'prove').length, reading: book.doors.filter(d => d.kind === 'read').length, ...(book.doors.some(d => d.kind === 'review') ? { reviewing: book.doors.filter(d => d.kind === 'review').length } : {}), proved, read, setAside: Object.keys(book.aside).length, why, ...(heldNow ? { held: heldNow } : {}), ...(resting.length ? { resting } : {}) };
}
