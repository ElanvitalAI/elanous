// GRID-CAPTAIN-BORROWS-RESIDENCES, HQ's side. S: a captain writes jobs for borrowed seats into its folder (./residences.ts). C: no server may reach
// another one, and a captain may not know where a seat is. Q: who brings a job there and its answer back? A: HQ, once a minute, on the way it already
// has to each server: small texts and commits only. It lends seats while the captain lives, and starts a body with the port every body of the fleet has.
// A captain is another server too: HQ takes from it which piece, the commit to go on from and one line of report. The goal of the body is HQ's own.
// Observe = the book and `seats-lent` rows · judge = the lent row (seat and epoch) · recover = a job that has no body any more is said to be lost.
import { defaultGraphsDir } from '../../self-implement/graphs-dir.js';
import { spawnSync } from 'node:child_process';
import { goalOf, joinMain, type Chunk } from './captain-live.js';
import { envelopeId, type WorkEnvelope } from './envelope.js';
import { lessonSafe, recallLessons, recordLessons, type LessonProposal } from './lessons.js';
import { joinSkills, resolveSkillPins, teach } from './skills.js';
import { opsNumber } from '../ops-values/reader.js';
import { READER_ASKED, READER_BUSY, readersBusy, rememberReaderQuestions, type ReaderQuestion, type ReaderDaily } from './ask-reader.js';
import type { ReaderEnd } from './reader.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { join } from 'node:path';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import { handoverHandlers, saveWork, type SavedWork } from '../handover/index.js';
import { captainHandover, captainLeaves, handoverAsk, lastHead, type NextPorts } from './next-captain.js';
import { IN_REF, KEEP_REF, type GridBack, type GridJob, type Seat } from './residences.js';
import { checkRound, type Check, type Measured } from './green-recheck.js';
import type { MeasurementResult, Proposal } from '../undo-records/measure.js';

interface Running { readonly host: string; readonly seat: string; readonly epoch: number; readonly goal: string; misses: number; /** as the captain wrote it, for the captain after it */ readonly job?: GridJob }
export interface CarryBook { readonly batch: string; readonly captain: string; /** the captain's server and its folder there */ at: string; dir: string; /** end of the chunk, ms */ readonly until: number; readonly want: number; /** the chunk as HQ gave it */ readonly chunk: Chunk;
  checks?: Record<string, Check>; seats: Seat[]; running: Record<string, Running>; /** jobs the captain has an answer for */ done: string[]; /** tries to get a commit home */ keepMisses?: Record<string, number>; over?: string;
  /** The gathered branch and head that HQ has retained, not just the captain's receipt. */ gathered?: { branch: string; head: string }; gatherPending?: boolean;
  /** what the next captain goes on from (./next-captain.ts): the rows of the captain's own book as far as HQ read it, and the commits HQ has of each piece */ rows?: Record<string, unknown>[]; rowsRead?: number; kept?: Record<string, string[]>;
  /** where the unfinished pieces stand, by the name of their goal: the bodies save on their server, HQ takes the commits */ saved?: Record<string, SavedWork>; /** saves a newer one took the place of */ savedBefore?: string[];
  /** servers that cannot start pieces of this chunk yet, and when to ask them again */ notYet?: Record<string, number>;
  /** The last handover reached placement but found no place. */ placeWaiting?: boolean;
  /** Questions copied from the captain after HQ kept their commits. */ questions?: Record<string, ReaderQuestion>;
  readerAnswers?: Record<string, { state: 'asking' | 'answered'; end?: ReaderEnd }>;
  listKept?: Record<string, string>;
  readerDaily?: Record<string, Record<string, ReaderDaily>>;
  /** Questions started for each piece, across its commits and captain handovers. */
  readerTries?: Record<string, number>;
  /** Captain elapsed minutes from end.json, keyed by turn so repeated reads do not add again. */ endMinutes?: Record<string, number>;
  turn?: number; /** end of the last lease that was given to the captain */ leaseUntil?: number; begunAt?: number; /** since when its server does not answer */ unheard?: number; /** captains this chunk had */ captains?: number; /** servers whose captain is gone */ past?: readonly string[]; restarted?: string; /** the seat the captain itself works on */ own?: { readonly seat: string; readonly epoch: number } }
export interface Looked { readonly out: readonly GridJob[]; /** commits the captain wants at HQ before it calls them green */ readonly keep: readonly { readonly envelope: string; readonly head: string }[]; readonly questions?: readonly ReaderQuestion[]; readonly without: readonly string[]; readonly ended: boolean; /** Bounded, untrusted end receipt from the captain. */ readonly end?: unknown; /** it ended because its lease was over, with work left */ readonly cut?: boolean; /** ms since the captain said it lives */ readonly quiet: number; /** its process · absent = it did not say which */ readonly running?: boolean; /** lines of its book after those HQ has */ readonly rows?: readonly string[] }
/** `keep` = no server can do it, so the captain does it itself */
export interface NoStart { readonly no: string; readonly keep?: true }
export interface CarryPorts extends Partial<Pick<NextPorts, 'place' | 'begin' | 'machineEnded'>> {
  readonly now: () => number; /** where the runs of the round are written down */ readonly root: string;
  /** HQ's current known server names; an unavailable inventory disables learning. */ readonly lessonHosts?: () => readonly string[];
  readonly measured?: (host: string, dir: string, head: string) => Measured | null;
  readonly lendCheck?: (envelope: string, without: readonly string[]) => Promise<readonly Seat[]>;
  readonly renewCheck?: (envelope: string) => Promise<readonly Seat[]>;
  readonly startCheck?: (host: string, head: string, rows: readonly Proposal[], attempt: number) => boolean;
  readonly readCheck?: (host: string, head: string, rows: readonly Proposal[], attempt: number) => MeasurementResult[] | null | 'failed';
  readonly saveProposals?: (envelope: string, head: string, rows: readonly Proposal[]) => boolean;
  readonly savePartLists?: (envelope: string, head: string, writtenBy: string, secondReader: string) => boolean;
  /** null = the server did not answer */ readonly look: (host: string, dir: string, rowsRead: number) => Looked | null; /** the captain's own seat goes on while the chunk does */ readonly holdOwn?: () => Promise<unknown>;
  readonly put: (host: string, dir: string, name: string, value: unknown) => boolean;
  /** null means no measured subscription can take the question this round. */
  readonly reader?: (question: ReaderQuestion) => (() => Promise<ReaderEnd>) | null;
  readonly renew: () => Promise<readonly Seat[]>; readonly lend: (want: number, without: readonly string[]) => Promise<readonly Seat[]>; readonly back: (seats: readonly Pick<Seat, 'seat' | 'epoch'>[]) => Promise<unknown>;
  /** Retain the exact gathered branch at HQ before the captain's server can be released. */
  readonly keepGathered?: (branch: string, head: string) => ReturnType<CarryPorts['keep']>;
  readonly hostOf: (seat: string, epoch: number) => string | null;
  /** brings the commit a job starts from to the server of the seat, and says HQ's goal for it · `no` = why not */ readonly start: (job: GridJob, from: string, to: string) => ReturnType<typeof goalOf> | NoStart;
  /** the commit of a finished body, to the captain under `ref` */ readonly bring: (branch: string, head: string, from: string, to: string, ref: string) => string | null;
  readonly launch: (host: string, batchId: string, goal: ReturnType<typeof goalOf>) => { readonly ok: boolean; readonly notStarted?: boolean; readonly detail: string };
  readonly read: (host: string, batchId: string) => string | null | { readonly died: string } | { readonly unreachable: string };
  readonly alive: (host: string, batchIds: readonly string[]) => void;
  /** HQ gets a commit of the captain under a name of its own, to stay. `no` = it never will · `again` = not this time */ readonly keep: (piece: string, head: string) => { readonly ok: true } | { readonly no: string } | { readonly again: string };
  /** why a server cannot start pieces of this chunk now · null = it can. Absent = nobody looks */ readonly ready?: (host: string) => string | null;
  /** what the bodies of this chunk saved on a server so far · null = it did not say. Absent = nobody looks */ readonly saves?: (host: string) => readonly Omit<SavedWork, 'turn' | 'at'>[] | null; /** the same as `keep`, for a commit a body saved in the middle of its work */ readonly keepSaved?: (host: string, work: string, head: string) => ReturnType<CarryPorts['keep']>;
  /** servers that work for this chunk, for whoever deletes servers without work · none = the chunk is over */ readonly working: (hosts: readonly string[]) => void;
  /** the book is written before each step that another run must not do again */ readonly save: (book: CarryBook) => void;
}
const QUIET_MS = 5 * 60_000, LEASE_MS = 15 * 60_000, MISSES = 3;   // 출처: 내부 문서 `UNION-SPEC` §6a
const SHIPPED = /(?:CAPSULE_SHIP \S+ branch=(\S+) head=|CODE (\S+) [0-9a-f]{40}\.\.)([0-9a-f]{40})/u;
export const batchIdOf = (job: string): string => `grid-${job}`;
const envelopeOf = (text: string, goal: string): GridBack['end'] | null => {
  try { return (JSON.parse(text.slice(text.indexOf('{'))) as { envelopes: NonNullable<GridBack['end']>[] }).envelopes.find(e => e.id === goal) ?? null; } catch { return null; }
};

const SHA = /^[0-9a-f]{40}$/u;
/** More than this is no chunk of ours: the captain is treated as one that did not answer. */
export const MOST = { jobs: 64, bytes: 256 * 1024 };   // 출처: 내부 문서 `UNION-SPEC` §6a
/** What one look at a captain asks its server, and what the answer says. Read-only; the same words for every captain. */
export const lookScript = (dir: string, rowsRead = 0): string => `cd "$HOME/${dir.replace(/^~\//u, '')}" || exit 3
[ "$(ls out 2>/dev/null | grep -c '[.]json$')" -le ${MOST.jobs} ] || { echo TOO-MUCH; exit 4; }
[ "$(cat out/*.json keep/*.json without.json beat.json 2>/dev/null | wc -c)" -le ${MOST.bytes} ] || { echo TOO-MUCH; exit 4; }
for f in out/*.json; do [ -f "$f" ] && { printf 'OUT '; cat "$f"; echo; }; done
for f in keep/*.json; do [ -f "$f" ] && [ ! -f "kept/\${f#keep/}" ] && { printf 'KEEP '; cat "$f"; echo; }; done
for f in ask/*.json; do case "$f" in *.answer.json|*.status.json) continue;; esac; [ -f "$f" ] && [ ! -f "\${f%.json}.answer.json" ] && [ ! -f "\${f%.json}.status.json" ] && { printf 'ASK '; cat "$f"; echo; }; done | head -c ${MOST.bytes / 2}; echo
[ -f without.json ] && { printf 'WITHOUT '; cat without.json; echo; }
[ -f beat.json ] && { printf 'BEAT '; cat beat.json; echo; }
[ -f end.json ] && { echo ENDED; printf 'END '; head -c ${MOST.bytes / 4} end.json | base64 | tr -d '\\n'; echo; grep -Eq '"stopped": *"lease-lost"' end.json && echo CUT; }
[ -f captain.json ] && p=$(sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p' captain.json) && [ -n "$p" ] && { if kill -0 "$p" 2>/dev/null; then echo 'RUN true'; else echo 'RUN false'; fi; }
[ -f receipts.jsonl ] && tail -n +${Math.max(0, Math.floor(rowsRead)) + 1} receipts.jsonl | head -c ${MOST.bytes / 2} | sed 's/^/ROW /'; echo
echo "NOW $(date +%s)000"`;
export function lookedAt(r: { readonly status: number | null; readonly stdout: string }, now?: number): Looked | null {
  const lines = r.stdout.split('\n'); if (r.status !== 0 || r.stdout.length > MOST.bytes * 2) return null;
  const of = <T>(w: string): T[] => lines.filter(l => l.startsWith(`${w} `)).flatMap(l => { try { return [JSON.parse(l.slice(w.length + 1)) as T]; } catch { return []; } });
  const run = of<boolean>('RUN')[0];
  let end: unknown; try { const line = lines.find(l => l.startsWith('END ')); if (line) end = JSON.parse(Buffer.from(line.slice(4), 'base64').toString('utf8')); } catch { /* an unreadable receipt is not zero */ }
  return { end, rows: lines.filter(l => l.startsWith('ROW ')).map(l => l.slice(4)), ...(typeof run === 'boolean' ? { running: run } : {}), out: of<GridJob>('OUT').filter(j => typeof j?.name === 'string' && typeof j.goal?.id === 'string' && typeof j.goal.base === 'string' && Array.isArray(j.pieces)),
    keep: of<Looked['keep'][number]>('KEEP').filter(k => typeof k?.envelope === 'string' && typeof k.head === 'string' && SHA.test(k.head)),
    questions: of<ReaderQuestion>('ASK'),
    without: of<unknown[]>('WITHOUT').flat().filter((x): x is string => typeof x === 'string' && /^r-[0-9a-f]+$/u.test(x)), ended: lines.includes('ENDED'), ...(lines.includes('CUT') ? { cut: true } : {}), quiet: (now ?? of<number>('NOW')[0] ?? 0) - (of<number>('BEAT')[0] ?? 0) };
}
const NAME = /^[\w-]{1,120}$/u;
/** Why a job is none of this chunk · null = it is one. */
export const refusedJob = (book: Pick<CarryBook, 'chunk' | 'seats'>, j: GridJob): string | null =>
  !NAME.test(j.name) || !j.name.startsWith(`${j.seat}-${j.epoch}-`) || !book.seats.some(s => s.seat === j.seat && s.epoch === j.epoch) ? 'its seat is not one of this captain' : !SHA.test(j.goal.base) ? 'its start is no commit'
    : !j.pieces.length || new Set(j.pieces).size !== j.pieces.length || j.pieces.some(p => !book.chunk.envelopes.some(e => envelopeId(e) === p)) || j.goal.id !== `${book.chunk.batch}-${j.pieces[0]!.slice(0, 10)}` ? 'it is no piece of this chunk' : null;
/** The goal of a job, made from HQ's chunk. The start is checked in HQ's repository, where it was just fetched: a first try begins where the chunk
 *  says, with today's main merged in for a pull request, and a second one goes on from there. */
export function goalOfJob(repo: string, chunk: Chunk, job: GridJob, lessons?: ReturnType<typeof recallLessons>): ReturnType<typeof goalOf> | NoStart {
  const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' }), after = (a: string) => git('merge-base', '--is-ancestor', a, job.goal.base).status === 0, tree = (c: string) => git('rev-parse', `${c}^{tree}`).stdout.trim();
  const group = job.pieces.map(p => chunk.envelopes.find(e => envelopeId(e) === p)!); if (!group.length || group.some(e => !e)) return { no: 'its pieces are not in the chunk', keep: true };
  const from = group[0]!.from, start = job.goal.base;
  if (group.some(e => (e.verb ?? 'make') !== (group[0]!.verb ?? 'make') || (e.gives ?? 'code') !== (group[0]!.gives ?? 'code'))) return { no: 'a body cannot mix verbs or result kinds', keep: true };
  if (!after(chunk.base) || from && !after(from.head)) return { no: 'its start does not come after the start of the chunk', keep: true };
  const joined = from ? joinMain(repo, chunk.base, from.head) : undefined; if (joined === null) return { no: 'main cannot be merged into this pull request', keep: true };
  if (!job.why && (from ? tree(start) !== tree(joined!.start) : start !== chunk.base)) return { no: 'its start is not the start of this piece', keep: true };
  // The body on another server reads the same skills as one beside the captain.
  const skills = resolveSkillPins(repo, chunk.base, group.flatMap(e => e.skills)); if (!skills.ok) return { no: skills.reason, keep: true };
  const byKind = new Map<string, NonNullable<WorkEnvelope['lessons']>>();
  for (const e of group) byKind.set(e.kind, (lessons ?? []).filter(l => l.kind === e.kind).map(({ text, evidence }) => ({ text, evidence })));
  return teach(goalOf(chunk, group, job.why ? { head: start, why: String(job.why).slice(0, 400) } : undefined, joined && { ...joined, start }, byKind), joinSkills(skills.skills));
}

/** The captain's book as far as it is whole. A line that is still being written is read in the next round. */
function readRows(book: CarryBook, lines: readonly string[], p: CarryPorts): void {
  for (const [n, l] of lines.entries()) {
    let row: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(l);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      row = parsed as Record<string, unknown>;
    } catch {
      // A final line may still be in flight. Never skip a broken middle line.
      if (n === lines.length - 1) break;
      p.save(book);
      throw new Error(`Invalid captain receipt at line ${(book.rowsRead ?? 0) + 1}`);
    }
    const piece = book.chunk.envelopes.find(e => envelopeId(e) === row.envelope);
    if (piece && (row.settled === 'taken' || row.settled === 'answered') && Array.isArray(row.lessons) && p.lessonHosts) {
      try { const hosts = p.lessonHosts(); if (!lessonSafe(p.root, piece.kind, hosts)) { delete row.lessons; } else recordLessons(p.root, book.batch, piece, String(row.envelope), row.lessons as LessonProposal[], hosts); } catch { return; } // retry this row, never advance past an unavailable ledger
    }
    // Raw proposals need not be copied into the HQ carry book.
    delete row.lessons;
    (book.rows ??= []).push(row);
    book.rowsRead = (book.rowsRead ?? 0) + 1;
    p.save(book);
  }
}
/** Commits the captain is about to call green come home first. A piece of another chunk is none of ours. */
function keepSeen(book: CarryBook, p: CarryPorts, seen: Looked, offers: { envelope: string; head: string }[]): number {
  let n = 0;
  for (const k of seen.keep) {
    if (!book.chunk.envelopes.some(e => envelopeId(e) === k.envelope)) continue;
    const got = p.keep(k.envelope, k.head);
    // Until a separate server has checked this measurement, having the commit is not approval.
    if (book.chunk.envelopes.find(e => envelopeId(e) === k.envelope)?.measurement && 'ok' in got) { if (!book.kept?.[k.envelope]?.includes(k.head)) { ((book.kept ??= {})[k.envelope] ??= []).push(k.head); p.save(book); } offers.push(k); continue; }
    const misses = 'again' in got ? (book.keepMisses?.[k.head] ?? 0) + 1 : 0;
    if ('again' in got && misses < MISSES) { (book.keepMisses ??= {})[k.head] = misses; p.save(book); continue; }
    if (p.put(book.at, book.dir, `kept/${k.envelope}.json`, { head: k.head, ...('ok' in got ? {} : { no: ('no' in got ? got.no : got.again).slice(0, 300) }) }) && 'ok' in got) n++;
    if ('ok' in got && !book.kept?.[k.envelope]?.includes(k.head)) { ((book.kept ??= {})[k.envelope] ??= []).push(k.head); p.save(book); }
  }
  return n;
}
/** The bodies name what they have on their own server every few minutes. HQ takes the newest of each, so a cut body or captain costs minutes. */
function takeSaves(book: CarryBook, p: CarryPorts): void {
  if (!p.saves || !p.keepSaved) return;
  const at = new Map<string, number>([[book.at, book.turn ?? 1]]); for (const r of Object.values(book.running)) at.set(r.host, r.epoch);
  const store = { read: (work: string) => book.saved?.[work] ?? null, write: (row: SavedWork) => { (book.saved ??= {})[row.work] = row; } };
  for (const [host, turn] of at) for (const s of p.saves(host) ?? []) {
    if (book.saved?.[s.work]?.head === s.head || !book.chunk.envelopes.some(e => (e.gives ?? 'code') === 'code' && s.work === `${book.chunk.batch}-${envelopeId(e).slice(0, 10)}`)) continue;
    // An older try may have left its save on another server: it does not take the place of the newer one.
    const piece = book.chunk.envelopes.map(envelopeId).find(id => s.work.endsWith(`-${id.slice(0, 10)}`))!, last = lastHead(book.rows ?? [], piece), have = book.saved?.[s.work];
    if (book.savedBefore?.includes(s.head) || have && last && have.base === last && s.base !== last) continue;
    if ('ok' in p.keepSaved(host, s.work, s.head)) { if (have) (book.savedBefore ??= []).push(have.head); saveWork(store, { ...s, turn, at: p.now() }); p.save(book); }
  }
}
/** What HQ does to have a commit for good. It takes no more than `most` bytes, and only what grew out of the start of the chunk. */
export function keepCommit(p: { /** null = done · else the error */ readonly git: (...args: string[]) => string | null; /** size of the new objects, asked on the captain's server */ readonly bytes: (head: string) => number | null }, o: { readonly from: string; readonly batch: string; readonly base: string; readonly piece: string; readonly head: string; readonly most: number; /** its name on that server */ readonly ref?: string }): ReturnType<CarryPorts['keep']> {
  const size = p.bytes(o.head); if (size === null) return { again: 'its size could not be read' }; if (size > o.most) return { no: `it holds ${size} bytes, more than ${o.most}` };
  const mine = `refs/grid-carry/keep-${o.head}`;
  try {
    const came = p.git('fetch', '-q', '--no-tags', '--no-write-fetch-head', o.from, `+${o.ref ?? `${KEEP_REF}${o.piece}`}:${mine}`) ?? p.git('merge-base', '--is-ancestor', o.head, mine); if (came !== null) return { again: `its commit did not come: ${came}` };
    if (p.git('merge-base', '--is-ancestor', o.base, o.head) !== null) return { no: 'it does not come after the start of the chunk' };
    const named = p.git('update-ref', `refs/op-keep/grid/${o.batch}/${o.piece}`, o.head); return named === null ? { ok: true } : { again: named };
  } finally { p.git('update-ref', '-d', mine); }
}

interface Said { started: number; answered: number; lost: number; kept?: number; note?: string }
export const CARRY_ROUND = join(defaultGraphsDir(), 'units/grid/carry-round.yaml');
/** Never block the carry round on a reader; the chunk book owns the answer until it reaches the current captain. */
/** Questions this process waits for. The book of a process that ended may still say asking, and nobody will answer that one. */
const asked = new Set<string>();
function carryReaders(book: CarryBook, p: CarryPorts): void {
  for (const [key, q] of Object.entries(book.questions ?? {})) {
    if (lastHead(book.rows ?? [], q.envelope) !== q.head || !book.kept?.[q.envelope]?.includes(q.head)) continue;
    const answers = book.readerAnswers ??= {}, mine = `${p.root}:${book.batch}:${key}`;
    if (answers[key]?.state === 'asking' && !asked.has(mine)) delete answers[key];
    const state = answers[key];
    if (state?.state === 'answered' && state.end) {
      p.put(book.at, book.dir, `ask/${key}.answer.json`, { envelope: q.envelope, head: q.head, end: state.end });
      continue;
    }
    if (state || !p.reader) continue;
    const start = p.reader(q);
    if (!start) { p.put(book.at, book.dir, `ask/${key}.status.json`, { envelope: q.envelope, head: q.head, reason: readersBusy(p.root) ? READER_BUSY : 'No eligible reader is available, or the question limit has been reached.' }); continue; }
    answers[key] = { state: 'asking' }; asked.add(mine); p.save(book);
    p.put(book.at, book.dir, `ask/${key}.status.json`, { envelope: q.envelope, head: q.head, reason: READER_ASKED });
    void start().then(end => {
      const clean = { ...end, summary: redactSecretText(end.summary), ...(end.reply === undefined ? {} : { reply: redactSecretText(end.reply) }) };
      answers[key] = { state: 'answered', end: clean };
      p.save(book);
      if (lastHead(book.rows ?? [], q.envelope) === q.head && book.kept?.[q.envelope]?.includes(q.head)) p.put(book.at, book.dir, `ask/${key}.answer.json`, { envelope: q.envelope, head: q.head, end: clean });
    }, () => { delete answers[key]; p.save(book); }).finally(() => asked.delete(mine));
  }
}

/** A measured piece without a verdict of the check, or whose yes is not saved yet. */
const uncheckedPiece = (book: CarryBook): boolean => book.chunk.envelopes.some(e => { const id = envelopeId(e), last = (book.rows ?? []).filter(r => r.envelope === id && !['unread', 'refused', 'lost'].includes(String(r.settled))).at(-1), c = book.checks?.[id]; return last?.settled === 'measured' && !c?.no && !c?.saved; });
const unsavedLists = (book: CarryBook): boolean => book.chunk.envelopes.some(e => { const id = envelopeId(e), row = (book.rows ?? []).filter(r => r.envelope === id && r.settled === 'agreed').at(-1); return e.kind === 'part-lists' && typeof row?.head === 'string' && book.listKept?.[id] !== row.head; });
/** No body starts after the time of a chunk. What was measured by then is still checked, for a bounded while: that check is HQ's own work. */
export const checksEnd = (book: Pick<CarryBook, 'until'>): number => book.until + opsNumber('grid-green-measure.yaml#check_grace_min') * 60_000;
export function carryingIsOver(book: CarryBook, p: Pick<CarryPorts, 'now' | 'machineEnded'>): boolean {
  if (book.over) return true;
  if (p.now() <= book.until || Object.keys(book.running).length || book.gatherPending) return false;
  return p.now() > checksEnd(book) || !uncheckedPiece(book) && !unsavedLists(book) && (book.unheard === undefined || p.machineEnded?.(book.at) === true);
}

/** One round, by the graph carry-round. Whatever does not go through is asked again in the next one. */
export async function carryOnce(book: CarryBook, p: CarryPorts): Promise<Said> {
  const said: Said = { started: 0, answered: 0, lost: 0 }; if (book.over) return { ...said, note: book.over };
  let seen: Looked | null = null, broke: unknown;
  const step = (f: () => Promise<string | { readonly outcome: string; readonly result: object }>): InProcessHandler => async () => { try { const r = await f(), evidence = { batch: book.batch }; return typeof r === 'string' ? { ok: true, outcome: r, result: {}, evidence } : { ok: true, outcome: r.outcome, result: r.result as Record<string, unknown>, evidence }; } catch (e) { broke = e; throw e; } };
  const handlers: InProcessHandlerRegistry = {
    'grid-look': step(async () => {
      seen = p.look(book.at, book.dir, book.rowsRead ?? 0); if (book.own) await p.holdOwn?.();
      const offers: { envelope: string; head: string }[] = [];
      const end = seen?.end as { batch?: unknown; minutes?: unknown } | undefined;
      if (seen?.ended && end?.batch === book.batch && typeof end.minutes === 'number' && Number.isFinite(end.minutes) && end.minutes >= 0) {
        (book.endMinutes ??= {})[String(book.turn ?? 1)] = end.minutes; p.save(book);
      }
      if (seen?.ended && p.keepGathered) {
        const e = seen.end as { batch?: unknown; branch?: unknown; head?: unknown } | undefined;
        if (e?.batch !== book.batch || !(e.branch === null && e.head === null || e.branch === `grid/${book.batch}` && typeof e.head === 'string' && SHA.test(e.head))) {
          book.gatherPending = true; p.save(book); said.note = 'the gathered branch receipt could not be read';
        } else if (typeof e.branch === 'string' && typeof e.head === 'string' && (book.gathered?.branch !== e.branch || book.gathered.head !== e.head)) {
          book.gatherPending = true; p.save(book);
          const kept = p.keepGathered(e.branch, e.head);
          if ('ok' in kept) { book.gathered = { branch: e.branch, head: e.head }; delete book.gatherPending; p.save(book); }
          else said.note = 'again' in kept ? kept.again : kept.no;
        } else if (book.gatherPending) { delete book.gatherPending; p.save(book); }
      }
      if (seen) { delete book.unheard; readRows(book, seen.rows ?? [], p); if (p.lessonHosts) { try { const lessons = recallLessons(p.root, p.lessonHosts()); p.put(book.at, book.dir, 'lessons.json', lessons); } catch { p.put(book.at, book.dir, 'lessons.json', []); } } const kept = keepSeen(book, p, seen, offers); if (kept) said.kept = kept; if (rememberReaderQuestions(book, (seen.questions ?? []).map(q => ({ ...q, partLists: book.chunk.envelopes.some(e => envelopeId(e) === q.envelope && e.kind === 'part-lists') ? true as const : undefined })), id => lastHead(book.rows ?? [], id))) p.save(book); carryReaders(book, p); takeSaves(book, p); } else book.unheard ??= p.now();
      for (const e of book.chunk.envelopes.filter(e => e.kind === 'part-lists')) {
        const id = envelopeId(e), rows = (book.rows ?? []).filter(r => r.envelope === id), agreed = rows.filter(r => r.settled === 'agreed').at(-1), head = agreed?.head;
        if (typeof head !== 'string' || lastHead(rows, id) !== head || !book.kept?.[id]?.includes(head) || book.listKept?.[id] === head) continue;
        const maker = rows.filter(r => r.settled === 'said' && r.head === head && Array.isArray(r.writers)).at(-1)?.writers, reader = agreed?.models;
        if (Array.isArray(maker) && maker.length && maker.every(x => typeof x === 'string' && x !== '?') && Array.isArray(reader) && reader.length && reader.every(x => typeof x === 'string') && p.savePartLists?.(id, head, maker.join(', '), reader.join(', '))) { (book.listKept ??= {})[id] = head; p.save(book); }
        else said.note = `the part list ${id.slice(0, 12)} could not be locked at HQ`;
      }
      const checkNote = await checkRound(book, p, offers); if (checkNote) said.note = checkNote;
      const { place, begin } = p, leaves = place && begin && p.now() < book.until ? captainLeaves(book, seen, p) : null;
      if (!leaves || !place || !begin) { if (seen) return 'well'; said.note = 'the captain\'s server did not answer'; return 'quiet'; }
      if (book.want > 0) { book.seats = [...await p.renew()]; p.save(book); }   // another captain comes, and the bodies on these seats are for it
      Object.assign(handlers, handoverHandlers(captainHandover(book, leaves, { ...p, place, begin }, row => {
        if (row.exit === 'waits' && row.why.includes('no place:')) { book.placeWaiting = true; p.save(book); }
        else if (row.exit === 'moved' || row.exit === 'waits') { delete book.placeWaiting; p.save(book); }
        said.note = `${row.exit}${row.turn ? `, turn ${row.turn}` : ''}: ${row.why}${row.exit === 'waits' ? '; next look in one minute' : ''}`;
      })));
      return { outcome: 'leaves', result: handoverAsk(book, leaves, p.now()) };
    }),
    'grid-carry': step(async () => { await carryJobs(book, p, seen!, said); return 'ok'; }),
    'grid-give-up': step(async () => {
      // The handover's long-wait check still raises a person. A known lack of room is not the end of this chunk: look again next round.
      if (book.placeWaiting && said.note?.startsWith('person: it has waited ') && p.now() < book.until) {
        book.unheard = p.now(); said.note += '; next look in one minute'; p.save(book); return 'ok';
      }
      book.over = said.note ?? 'nobody goes on with this chunk'; p.save(book); await p.back([...book.seats, ...(book.own ? [book.own] : [])]); return 'ok';
    }),
  };
  const { runGraph } = await import('../../graph-runner/runner.js');
  const run = await runGraph(CARRY_ROUND, { input: { ask: 'Carry one round of a chunk', context: { batch: book.batch }, prior: {} }, quiet: true, deps: { root: p.root, inProcessHandlers: handlers } });
  if (broke) throw broke;
  if (run.status !== 'done') throw new Error(`the round stopped at «${run.path.at(-1) ?? 'nothing'}»: ${run.nodes.at(-1)?.error ?? run.status}`);
  return said;
}

const NOT_YET_MS = 10 * 60_000;   // not-policy: servers bring main in every few minutes
/** The lease of the captain, its seats, its jobs and their answers. */
async function carryJobs(book: CarryBook, p: CarryPorts, seen: Looked, said: Said): Promise<void> {
  const dead = !seen.ended && seen.quiet > QUIET_MS;
  /** A server gets main some minutes after HQ. One without the start commit of this chunk refuses every piece (12-24 04:38: three in a row), so its seat goes back. */
  const seatsThatCan = async (missing: number): Promise<Seat[]> => {
    const later = book.notYet ??= {}, can: Seat[] = [];
    for (const s of await p.lend(missing, [...seen.without, ...Object.keys(later).filter(r => later[r]! > p.now())])) {
      const host = p.hostOf(s.seat, s.epoch), no = host && p.ready?.(host);
      if (!no) { can.push(s); continue; }
      later[s.residence] = p.now() + NOT_YET_MS; said.note = `a server gives no seat yet: ${no}`; await p.back([s]);
    }
    return can;
  };
  const answer = (name: string, back: GridBack) => { if (!p.put(book.at, book.dir, `in/${name}.json`, back)) return false; delete book.running[name]; book.done.push(name); p.save(book); if (back.lost) said.lost++; else said.answered++; return true; };
  if (!seen.ended && p.now() < book.until) {
    // The end is in the book first: a lease of which HQ does not know whether it arrived counts as given.
    const until = book.leaseUntil = Math.min(book.until, p.now() + LEASE_MS); p.save(book);
    p.put(book.at, book.dir, 'lease.json', { batch: book.batch, captain: book.captain, until, turn: book.turn ?? 1 });
  }
  if (book.want > 0 && !seen.ended && !dead && p.now() < book.until) {
    // A seat the captain has given up holds places nobody uses: it goes back, and another server gives them.
    const unused = (s: Seat) => seen.without.includes(s.residence) && !Object.values(book.running).some(r => r.seat === s.seat), held = await p.renew(), gone = held.filter(unused); if (gone.length) await p.back(gone);
    const kept = held.filter(s => !unused(s)), missing = book.want - kept.reduce((n, s) => n + s.places, 0);
    book.seats = [...kept, ...(missing > 0 ? await seatsThatCan(missing) : [])]; p.save(book);
    p.put(book.at, book.dir, 'seats.json', book.seats);
  }
  for (const [name, r] of Object.entries(book.running)) {
    if (p.hostOf(r.seat, r.epoch) === null) { delete book.running[name]; p.save(book); continue; }   // the captain sees the seat end and places the piece again
    const got = p.read(r.host, batchIdOf(name));
    if (got === null) { r.misses = 0; continue; }
    if (typeof got !== 'string') { if ('unreachable' in got && ++r.misses < MISSES) continue; answer(name, { name, lost: 'died' in got ? `its body died: ${got.died.slice(0, 200)}` : 'its server does not answer' }); continue; }
    const end = envelopeOf(got, r.goal); if (!end) { answer(name, { name, lost: 'its batch gave no answer for this piece' }); continue; }
    const isCode = r.job?.pieces.every(id => (book.chunk.envelopes.find(e => envelopeId(e) === id)?.gives ?? 'code') === 'code') ?? true;
    const ship = isCode && SHIPPED.exec(`${end.reply ?? ''}\n${end.summary}`), why = ship && ship[3] ? p.bring(ship[1] ?? ship[2]!, ship[3], r.host, book.at, `${IN_REF}${name}`) : null;
    if (why && ++r.misses < MISSES) continue;
    answer(name, why ? { name, lost: `its commit did not come: ${why.slice(0, 200)}` } : { name, end });
  }
  for (const job of seen.out) {
    if (seen.ended || dead || book.running[job.name] || book.done.includes(job.name)) continue;
    const mine = Object.values(book.running), no = refusedJob(book, job);
    if (no) { if (NAME.test(job.name)) answer(job.name, { name: job.name, ...(book.seats.some(s => s.seat === job.seat && s.epoch === job.epoch) ? { lost: `HQ does not carry it: ${no}`, keep: true } : { lost: 'its seat is gone' }) }); continue; }
    // Seats still held after the end start nothing new. What runs is brought home.
    if (p.now() >= book.until) { answer(job.name, { name: job.name, lost: 'the time of this chunk is over', keep: true }); continue; }
    // The seat is full, or a body of this piece still runs: it waits for the next round.
    if (mine.some(r => r.goal === job.goal.id) || mine.filter(r => r.seat === job.seat).length >= book.seats.find(s => s.seat === job.seat)!.places) continue;
    const host = p.hostOf(job.seat, job.epoch); if (!host) { answer(job.name, { name: job.name, lost: 'its seat is gone' }); continue; }
    const goal = p.start(job, book.at, host); if ('no' in goal) { answer(job.name, { name: job.name, lost: `not carried: ${goal.no.slice(0, 200)}`, ...(goal.keep ? { keep: true } : {}) }); continue; }
    book.running[job.name] = { host, seat: job.seat, epoch: job.epoch, goal: job.goal.id, misses: 0, job }; p.save(book);
    const go = p.launch(host, batchIdOf(job.name), goal);
    if (!go.ok && go.notStarted) answer(job.name, { name: job.name, lost: `not started: ${go.detail.slice(0, 200)}` }); else said.started++;
  }
  const byHost = new Map<string, string[]>(); for (const [name, r] of Object.entries(book.running)) byHost.set(r.host, [...byHost.get(r.host) ?? [], batchIdOf(name)]);
  for (const [host, ids] of byHost) p.alive(host, ids);
  // 12-24: the guardian saw no lease, no batch and no check on the captains' servers and deleted them. Whoever works here is named.
  // The server of a silent captain too, until the time of the chunk is over: what it did last may not be at HQ yet.
  p.working([...(book.gatherPending || !seen.ended && p.now() < book.until ? [book.at] : []), ...byHost.keys(), ...Object.values(book.checks ?? {}).flatMap(c => c.host ? [c.host] : [])]);
  if (seen.ended && !book.gatherPending && !byHost.size && !Object.values(book.checks ?? {}).some(c => c.host) && !unsavedLists(book)) { await p.back([...book.seats, ...(book.own ? [book.own] : [])]); book.seats = []; delete book.own; book.over = 'the captain has ended'; p.save(book); }
  if (!said.kept && book.want > 0 && dead && !byHost.size && book.seats.every(s => p.hostOf(s.seat, s.epoch) === null)) said.note = 'the captain is silent and its seats have ended';
}
