// GRID-CAPTAIN-BORROWS-RESIDENCES, the captain's side. S: a captain runs its bodies on its own server. C: one chunk is then as large as that server's
// memory, and a captain can neither reach another server nor write HQ's ledger. Q: how does it use bodies elsewhere? A: HQ lends it seats (rows in
// seats.json, each an opaque residence with an epoch). The captain puts a job into `out/`, HQ carries it to that residence and brings the answer to `in/`.
// A seat that goes away takes only its own jobs with it: they are placed again and lose no try. An answer of an older placing is never read.
// Observe = moves.jsonl · judge = the rows of seats.json, the epoch in the name of a job, the commit's ancestry · recover = another seat, else the captain's own server.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReaderEnd } from './reader.js';

/** One residence for a while, as HQ's ledger lends it. It names no server. */
export interface Seat { readonly seat: string; readonly residence: string; readonly kinds: readonly string[]; readonly places: number; readonly until: number; readonly epoch: number }
export type GridGoal = { readonly id: string; readonly base: string };
type End = ReaderEnd & { readonly id: string };
export interface GridJob { readonly name: string; readonly seat: string; readonly epoch: number; readonly residence: string; /** its name and the commit it starts from. The text of a body is HQ's own (./carry.ts) */ readonly goal: GridGoal; /** the envelopes one body does */ readonly pieces: readonly string[]; /** a second try: how the first one ended. A report, never an order */ readonly why?: string }
export type GridAsk = Pick<GridJob, 'pieces' | 'why'> & { readonly avoidHere?: boolean; readonly avoidResidence?: string };
/** What HQ brings back: the end of the body, or why there is none. */
export interface GridBack { readonly name: string; readonly end?: End; readonly lost?: string; /** no residence can do this piece: HQ does not carry it */ readonly keep?: true }
export interface AcrossPorts { /** bodies at once on the captain's own server */ readonly places: number; readonly now: () => number; readonly wait: (ms: number) => Promise<void>; /** the commit a body handed over */ readonly headOf: (end: End) => string | null; /** its brain had no seat: it says nothing about the work */ readonly full: (end: End) => boolean; /** the chunk is still this captain's */ readonly mine: () => boolean }

export const OUT_REF = 'refs/grid-out/', IN_REF = 'refs/grid-in/', KEEP_REF = 'refs/grid-keep/';
const JOB = /^[\w-]+\.json$/u;
export const putJson = (at: string, value: unknown): void => { writeFileSync(`${at}.tmp`, JSON.stringify(value)); renameSync(`${at}.tmp`, at); };
export const jobsIn = (dir: string): GridJob[] => existsSync(join(dir, 'out')) ? readdirSync(join(dir, 'out')).filter(f => JOB.test(f)).map(f => JSON.parse(readFileSync(join(dir, 'out', f), 'utf8')) as GridJob) : [];

export function acrossResidences<G extends GridGoal>(dir: string, repo: string, here: (goal: G) => Promise<End[]>, p: AcrossPorts): { readonly place: (goal: G, ask: GridAsk) => Promise<(End & { readonly at?: string })[]>; /** names what came too late, and lets go of every carried commit but these */ readonly close: (still: ReadonlySet<string>) => void } {
  const busy = new Map<string, number>(), unfit = new Set<string>(), adopted = new Set<string>(); let own = 0;
  for (const d of ['out', 'in']) mkdirSync(join(dir, d), { recursive: true });
  const git = (...a: string[]) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  // HQ lends seats only while the captain is alive. It says so whenever a piece waits; when none does it needs no seat.
  // the wait: an answer, a new seat or the end of a seat comes as a file from HQ, once a minute at most
  const beat = () => putJson(join(dir, 'beat.json'), p.now()), pause = () => { beat(); return p.wait(2000); }; beat();
  const note = (what: string, goal: string, row: object) => appendFileSync(join(dir, 'moves.jsonl'), `${JSON.stringify({ at: new Date(p.now()).toISOString(), what, goal, ...row })}\n`);
  const key = (s: Pick<Seat, 'seat' | 'epoch'>) => `${s.seat}-${s.epoch}`;
  const seats = (): Seat[] => { try { return ((JSON.parse(readFileSync(join(dir, 'seats.json'), 'utf8')) as Seat[])).filter(s => s.until > p.now() && s.kinds.includes('subagent')); } catch { return []; } };
  const holds = (j: GridJob) => seats().some(s => s.seat === j.seat && s.epoch === j.epoch);
  const shelve = (j: GridJob, as: 'done' | 'dropped') => { git('update-ref', '-d', `${OUT_REF}${j.name}`); try { renameSync(join(dir, 'out', `${j.name}.json`), join(dir, 'out', `${j.name}.${as}`)); } catch { /* it is gone already */ } };
  const giveUp = (residence: string) => { unfit.add(residence); putJson(join(dir, 'without.json'), [...unfit]); };
  const answer = async (job: GridJob): Promise<GridBack> => {
    const at = join(dir, 'in', `${job.name}.json`);
    for (;;) {
      if (!p.mine()) throw new Error('the lease of the chunk is gone');
      // The seat comes first: what is brought after its end belongs to an older epoch, and the piece is placed again.
      if (!holds(job)) return { name: job.name, lost: 'its seat is gone' };
      if (existsSync(at)) return JSON.parse(readFileSync(at, 'utf8')) as GridBack;
      await pause();
    }
  };
  /** The work must begin where the captain said, and be here. */
  const bad = (end: End, goal: GridGoal & { readonly deliverable?: string }): string | null => {
    if (end.id !== goal.id) return 'the answer names another piece';
    if (goal.deliverable && goal.deliverable !== 'code') return null;
    const head = p.headOf(end); if (!head) return null;
    return git('merge-base', '--is-ancestor', goal.base, head).status === 0 ? null : `its commit ${head.slice(0, 12)} is not here or did not begin at ${goal.base.slice(0, 12)}`;
  };
  // A captain that starts again merges main anew: another commit with the same content.
  const sameStart = (a: string, b: string): boolean => a === b || ((x, y) => x.status === 0 && x.stdout === y.stdout)(git('rev-parse', `${a}^{tree}`), git('rev-parse', `${b}^{tree}`));
  const elsewhere = async (goal: G, ask: GridAsk, seat: Seat | null, old: GridJob | undefined): Promise<{ end: End; at: string } | { moved: string; residence: string; keep?: true }> => {
    const n = readdirSync(join(dir, 'out')).length, job = old ?? { name: `${key(seat!)}-${goal.id.slice(-10)}-${n}`, seat: seat!.seat, epoch: seat!.epoch, residence: seat!.residence, goal: { id: goal.id, base: goal.base }, pieces: ask.pieces, ...(ask.why ? { why: ask.why.replace(/\s+/gu, ' ').slice(0, 400) } : {}) }, k = key(job);
    busy.set(k, (busy.get(k) ?? 0) + 1);
    try {
      if (!old) {
        const ref = git('update-ref', `${OUT_REF}${job.name}`, goal.base); if (ref.status !== 0) throw new Error(`no start for ${goal.id}: ${ref.stderr.slice(0, 200)}`);
        putJson(join(dir, 'out', `${job.name}.json`), job);
      }
      note(old ? 'taken over' : 'placed', goal.id, { residence: job.residence, job: job.name });
      const back = await answer(job), why = back.lost ?? (back.end ? bad(back.end, goal) : 'an empty answer');
      shelve(job, why ? 'dropped' : 'done');
      if (why) return { moved: why, residence: job.residence, ...(back.keep ? { keep: true } : {}) };
      note('back', goal.id, { residence: job.residence, state: back.end!.state });
      return { end: back.end!, at: job.residence };
    } finally { busy.set(k, busy.get(k)! - 1); }
  };
  const place = async (goal: G, ask: GridAsk): Promise<(End & { at?: string })[]> => {
    let last: End | undefined, triedHere = !!ask.avoidHere, home = false; const full = new Set<string>(ask.avoidResidence ? [ask.avoidResidence] : []);
    for (;;) {
      if (!p.mine()) throw new Error('the lease of the chunk is gone');
      // A captain before this one may have placed it already: its body is waited for, not doubled.
      const left = jobsIn(dir).filter(j => j.goal.id === goal.id && sameStart(j.goal.base, goal.base) && !adopted.has(j.name)), old = left.find(holds);
      for (const j of left) if (!holds(j)) shelve(j, 'dropped');
      if (!old && !triedHere && own < p.places) {
        own++; let ends: End[]; try { ends = await here(goal); } finally { own--; }
        const end = ends.find(e => e.id === goal.id); if (!end || end.state !== 'refused' && !p.full(end)) return ends;
        last = { ...end, state: 'refused' }; triedHere = true; note('refused here', goal.id, { why: end.summary.slice(0, 200) }); continue;
      }
      const fit = home ? [] : seats().filter(s => !unfit.has(s.residence) && !full.has(s.residence)), seat = fit.filter(s => (busy.get(key(s)) ?? 0) < s.places).sort((a, b) => (b.places - (busy.get(key(b)) ?? 0)) - (a.places - (busy.get(key(a)) ?? 0)))[0] ?? null;
      if (!old && !seat) { if (last && triedHere && !fit.length) return [last]; await pause(); continue; }
      if (old) adopted.add(old.name);
      const got = await elsewhere(goal, ask, seat, old);
      if ('moved' in got) { note('moved', goal.id, { residence: got.residence, why: got.moved }); if (got.keep) home = true; else if (got.moved !== 'its seat is gone') giveUp(got.residence); continue; }
      if (got.end.state === 'refused' || p.full(got.end)) { last = { ...got.end, state: 'refused' }; note('moved', goal.id, { residence: got.at, why: got.end.summary.slice(0, 200) }); /* a full brain has room again later */ if (p.full(got.end)) full.add(got.at); else giveUp(got.at); continue; }
      return [{ ...got.end, at: got.at }];
    }
  };
  const close = (still: ReadonlySet<string>) => {
    for (const f of readdirSync(join(dir, 'in')).filter(x => JOB.test(x))) { const name = f.slice(0, -5); if (!existsSync(join(dir, 'out', `${name}.done`)) && (JSON.parse(readFileSync(join(dir, 'in', f), 'utf8')) as GridBack).end) note('late', name, {}); }
    const kept = git('for-each-ref', '--format=%(refname) %(objectname)', IN_REF).stdout.split('\n').filter(Boolean).map(l => l.split(' '));
    for (const [ref, head] of kept) if (existsSync(join(dir, 'in', `${ref!.slice(IN_REF.length)}.json`)) && !still.has(head!)) git('update-ref', '-d', ref!);
  };
  return { place, close };
}
