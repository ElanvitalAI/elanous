// GRID-CAPTAIN-BORROWS-RESIDENCES, HQ's side. S: a captain writes jobs for borrowed seats into its folder (./residences.ts). C: no server may reach
// another one, and a captain may not know where a seat is. Q: who brings a job there and its answer back? A: HQ, once a minute, on the way it already
// has to each server: small texts and commits only. It lends seats while the captain lives, and starts a body with the port every body of the fleet has.
// A captain is another server too: HQ takes from it which piece, the commit to go on from and one line of report. The goal of the body is HQ's own.
// Observe = the book and `seats-lent` rows · judge = the lent row (seat and epoch) · recover = a job that has no body any more is said to be lost.
import { spawnSync } from 'node:child_process';
import { goalOf, joinMain, type Chunk } from './captain-live.js';
import { envelopeId } from './envelope.js';
import { IN_REF, type GridBack, type GridJob, type Seat } from './residences.js';

interface Running { readonly host: string; readonly seat: string; readonly epoch: number; readonly goal: string; misses: number }
export interface CarryBook { readonly batch: string; readonly captain: string; /** the captain's server and its folder there */ readonly at: string; readonly dir: string; /** end of the chunk, ms */ readonly until: number; readonly want: number; /** the chunk as HQ gave it */ readonly chunk: Chunk;
  seats: Seat[]; running: Record<string, Running>; /** jobs the captain has an answer for */ done: string[]; over?: string }
export interface Looked { readonly out: readonly GridJob[]; readonly without: readonly string[]; readonly ended: boolean; /** ms since the captain said it lives */ readonly quiet: number }
/** `keep` = no server can do it, so the captain does it itself */
export interface NoStart { readonly no: string; readonly keep?: true }
export interface CarryPorts {
  readonly now: () => number;
  /** null = the server did not answer */ readonly look: (host: string, dir: string) => Looked | null;
  readonly put: (host: string, dir: string, name: string, value: unknown) => boolean;
  readonly renew: () => Promise<readonly Seat[]>; readonly lend: (want: number, without: readonly string[]) => Promise<readonly Seat[]>; readonly back: (seats: readonly Seat[]) => Promise<unknown>;
  readonly hostOf: (seat: string, epoch: number) => string | null;
  /** brings the commit a job starts from to the server of the seat, and says HQ's goal for it · `no` = why not */ readonly start: (job: GridJob, from: string, to: string) => ReturnType<typeof goalOf> | NoStart;
  /** the commit of a finished body, to the captain under `ref` */ readonly bring: (branch: string, head: string, from: string, to: string, ref: string) => string | null;
  readonly launch: (host: string, batchId: string, goal: ReturnType<typeof goalOf>) => { readonly ok: boolean; readonly notStarted?: boolean; readonly detail: string };
  readonly read: (host: string, batchId: string) => string | null | { readonly died: string } | { readonly unreachable: string };
  readonly alive: (host: string, batchIds: readonly string[]) => void;
  /** the book is written before each step that another run must not do again */ readonly save: (book: CarryBook) => void;
}
const QUIET_MS = 5 * 60_000, MISSES = 3;   // 출처: 내부 문서 `UNION-SPEC` §6a
const SHIPPED = /(?:CAPSULE_SHIP \S+ branch=(\S+) head=|CODE (\S+) [0-9a-f]{40}\.\.)([0-9a-f]{40})/u;
export const batchIdOf = (job: string): string => `grid-${job}`;
const envelopeOf = (text: string, goal: string): GridBack['end'] | null => {
  try { return (JSON.parse(text.slice(text.indexOf('{'))) as { envelopes: NonNullable<GridBack['end']>[] }).envelopes.find(e => e.id === goal) ?? null; } catch { return null; }
};

/** More than this is no chunk of ours: the captain is treated as one that did not answer. */
export const MOST = { jobs: 64, bytes: 256 * 1024 };   // 출처: 내부 문서 `UNION-SPEC` §6a
/** What one look at a captain asks its server, and what the answer says. Read-only; the same words for every captain. */
export const lookScript = (dir: string): string => `cd "$HOME/${dir.replace(/^~\//u, '')}" || exit 3
[ "$(ls out 2>/dev/null | grep -c '[.]json$')" -le ${MOST.jobs} ] || { echo TOO-MUCH; exit 4; }
[ "$(cat out/*.json without.json beat.json 2>/dev/null | wc -c)" -le ${MOST.bytes} ] || { echo TOO-MUCH; exit 4; }
for f in out/*.json; do [ -f "$f" ] && { printf 'OUT '; cat "$f"; echo; }; done
[ -f without.json ] && { printf 'WITHOUT '; cat without.json; echo; }
[ -f beat.json ] && { printf 'BEAT '; cat beat.json; echo; }
[ -f end.json ] && echo ENDED
echo "NOW $(date +%s)000"`;
export function lookedAt(r: { readonly status: number | null; readonly stdout: string }, now?: number): Looked | null {
  const lines = r.stdout.split('\n'); if (r.status !== 0 || r.stdout.length > MOST.bytes * 2) return null;
  const of = <T>(w: string): T[] => lines.filter(l => l.startsWith(`${w} `)).flatMap(l => { try { return [JSON.parse(l.slice(w.length + 1)) as T]; } catch { return []; } });
  return { out: of<GridJob>('OUT').filter(j => typeof j?.name === 'string' && typeof j.goal?.id === 'string' && typeof j.goal.base === 'string' && Array.isArray(j.pieces)),
    without: of<unknown[]>('WITHOUT').flat().filter((x): x is string => typeof x === 'string' && /^r-[0-9a-f]+$/u.test(x)), ended: lines.includes('ENDED'), quiet: (now ?? of<number>('NOW')[0] ?? 0) - (of<number>('BEAT')[0] ?? 0) };
}
const NAME = /^[\w-]{1,120}$/u, SHA = /^[0-9a-f]{40}$/u;
/** Why a job is none of this chunk · null = it is one. */
export const refusedJob = (book: Pick<CarryBook, 'chunk' | 'seats'>, j: GridJob): string | null =>
  !NAME.test(j.name) || !j.name.startsWith(`${j.seat}-${j.epoch}-`) || !book.seats.some(s => s.seat === j.seat && s.epoch === j.epoch) ? 'its seat is not one of this captain' : !SHA.test(j.goal.base) ? 'its start is no commit'
    : !j.pieces.length || new Set(j.pieces).size !== j.pieces.length || j.pieces.some(p => !book.chunk.envelopes.some(e => envelopeId(e) === p)) || j.goal.id !== `${book.chunk.batch}-${j.pieces[0]!.slice(0, 10)}` ? 'it is no piece of this chunk' : null;
/** The goal of a job, made from HQ's chunk. The start is checked in HQ's repository, where it was just fetched: a first try begins where the chunk
 *  says, with today's main merged in for a pull request, and a second one goes on from there. */
export function goalOfJob(repo: string, chunk: Chunk, job: GridJob): ReturnType<typeof goalOf> | NoStart {
  const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' }), after = (a: string) => git('merge-base', '--is-ancestor', a, job.goal.base).status === 0, tree = (c: string) => git('rev-parse', `${c}^{tree}`).stdout.trim();
  const group = job.pieces.map(p => chunk.envelopes.find(e => envelopeId(e) === p)!), from = group[0]!.from, start = job.goal.base;
  if (!after(chunk.base) || from && !after(from.head)) return { no: 'its start does not come after the start of the chunk', keep: true };
  const joined = from ? joinMain(repo, chunk.base, from.head) : undefined; if (joined === null) return { no: 'main cannot be merged into this pull request', keep: true };
  if (!job.why && (from ? tree(start) !== tree(joined!.start) : start !== chunk.base)) return { no: 'its start is not the start of this piece', keep: true };
  return goalOf(chunk, group, job.why ? { head: start, why: String(job.why).slice(0, 400) } : undefined, joined && { ...joined, start });
}

/** One round. Whatever does not go through is asked again in the next one. */
export async function carryOnce(book: CarryBook, p: CarryPorts): Promise<{ started: number; answered: number; lost: number; note?: string }> {
  const said = { started: 0, answered: 0, lost: 0 };
  if (book.over) return { ...said, note: book.over };
  const seen = p.look(book.at, book.dir);
  // Seats of a captain nobody hears from are not renewed: they end by themselves and go back.
  if (!seen) return { ...said, note: 'the captain\'s server did not answer' };
  const dead = !seen.ended && seen.quiet > QUIET_MS;
  const answer = (name: string, back: GridBack) => { if (!p.put(book.at, book.dir, `in/${name}.json`, back)) return false; delete book.running[name]; book.done.push(name); p.save(book); if (back.lost) said.lost++; else said.answered++; return true; };
  if (!seen.ended && !dead && p.now() < book.until) {
    const kept = await p.renew(), missing = book.want - kept.reduce((n, s) => n + s.places, 0);
    book.seats = [...kept, ...(missing > 0 ? await p.lend(missing, seen.without) : [])]; p.save(book);
    p.put(book.at, book.dir, 'seats.json', book.seats);
  }
  for (const [name, r] of Object.entries(book.running)) {
    if (p.hostOf(r.seat, r.epoch) === null) { delete book.running[name]; p.save(book); continue; }   // the captain sees the seat end and places the piece again
    const got = p.read(r.host, batchIdOf(name));
    if (got === null) { r.misses = 0; continue; }
    if (typeof got !== 'string') { if ('unreachable' in got && ++r.misses < MISSES) continue; answer(name, { name, lost: 'died' in got ? `its body died: ${got.died.slice(0, 200)}` : 'its server does not answer' }); continue; }
    const end = envelopeOf(got, r.goal); if (!end) { answer(name, { name, lost: 'its batch gave no answer for this piece' }); continue; }
    const ship = SHIPPED.exec(`${end.reply ?? ''}\n${end.summary}`), why = ship && ship[3] ? p.bring(ship[1] ?? ship[2]!, ship[3], r.host, book.at, `${IN_REF}${name}`) : null;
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
    book.running[job.name] = { host, seat: job.seat, epoch: job.epoch, goal: job.goal.id, misses: 0 }; p.save(book);
    const go = p.launch(host, batchIdOf(job.name), goal);
    if (!go.ok && go.notStarted) answer(job.name, { name: job.name, lost: `not started: ${go.detail.slice(0, 200)}` }); else said.started++;
  }
  const byHost = new Map<string, string[]>(); for (const [name, r] of Object.entries(book.running)) byHost.set(r.host, [...byHost.get(r.host) ?? [], batchIdOf(name)]);
  for (const [host, ids] of byHost) p.alive(host, ids);
  if (seen.ended && !byHost.size) { await p.back(book.seats); book.seats = []; book.over = 'the captain has ended'; p.save(book); }
  else if (dead && !byHost.size && book.seats.every(s => p.hostOf(s.seat, s.epoch) === null)) return { ...said, note: 'the captain is silent and its seats have ended' };
  return said;
}
