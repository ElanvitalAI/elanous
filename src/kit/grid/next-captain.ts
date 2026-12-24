// GRID-CAPTAIN-HANDS-ON. S: a captain works off a chunk on a server that may go away any minute. C: HQ kept its green commits, but its book was only
// there and nobody went on: the rest of the chunk was lost, and what was finished could not be told from what was not. Q: who goes on, from where, and
// how is there never more than one captain? A: HQ copies the book every minute. The way to the next captain is the subgraph every body has
// (graphs/units/handover.yaml); here are only its ports for a captain: it is over when its machine or process has ended or its last lease is
// past, its place is a lent seat, and what it goes on from is the book, the commits HQ has and the jobs that still run.
// A lease of an older turn is no lease (./captain-live.ts).
// Observe = `turn`, `past` and the handover rows in the book of the chunk · judge = why the old one is gone · recover = the next captain, as often as the unit allows.
import type { HandoverAsk, HandoverPorts, HandoverRow } from '../handover/index.js';
import type { Chunk } from './captain-live.js';
import type { CarryBook, Looked } from './carry.js';
import { envelopeId } from './envelope.js';
import type { GridJob, Seat } from './residences.js';
import type { ReaderQuestion } from './ask-reader.js';

export interface BookRow { readonly settled: string; readonly envelope: string; readonly head?: string }
/** What the next captain finds in its folder, and the commits its server needs for that. */
export interface Estate { readonly turn: number; readonly chunk: Chunk; readonly rows: readonly unknown[]; readonly jobs: readonly GridJob[]; /** without them it would take the jobs for lost */ readonly seats: readonly Seat[]; readonly commits: readonly string[]; readonly questions: readonly ReaderQuestion[] }
export interface Place { readonly at: string; readonly dir: string; readonly seat?: { readonly seat: string; readonly epoch: number } }
export interface NextPorts {
  readonly now: () => number; readonly machineEnded?: (host: string) => boolean; readonly save: (book: CarryBook) => void;
  /** a place on a server that is none of `past`, with the estate in a new folder there. Nothing runs yet. Absent = HQ starts no captain */ readonly place?: (estate: Estate, past: readonly string[]) => Promise<Place | { readonly no: string }>;
  readonly back: (seats: readonly { readonly seat: string; readonly epoch: number }[]) => Promise<unknown>;
  /** the lease of this turn, then the captain. A text = it did not start. It throws when nobody knows */ readonly begin?: (at: string, dir: string, lease: { readonly batch: string; readonly captain: string; readonly until: number; readonly turn: number }) => true | string;
}
export const SKEW_MS = 60_000, START_MS = 10 * 60_000, LEASE_MS = 15 * 60_000;   // not-policy: clocks of two servers differ by less than a minute; 출처: 내부 문서 `UNION-SPEC` §6a

/** null = the captain works as far as HQ can see. `over` = it cannot work any more. `here` = its server is well: it goes on in its own folder. */
export function captainLeaves(book: Pick<CarryBook, 'at' | 'leaseUntil' | 'begunAt'>, seen: Looked | null, p: Pick<NextPorts, 'now' | 'machineEnded'>): { readonly why: string; readonly here: boolean; readonly over: boolean } | null {
  // It stopped because HQ was away longer than its lease: the chunk still has time, so it goes on.
  if (seen?.ended && seen.cut) return { why: 'it ended without a lease', here: true, over: seen.running !== true };
  if (seen) return seen.ended || seen.running ? null : seen.running === false ? { why: 'its process has ended without an end', here: true, over: true }
    : book.begunAt !== undefined && p.now() > book.begunAt + START_MS ? { why: 'it was told to start and did not', here: true, over: true } : null;
  return p.machineEnded?.(book.at) ? { why: 'its server is gone', here: false, over: true } : { why: 'its server does not answer', here: false, over: book.leaseUntil !== undefined && p.now() > book.leaseUntil + SKEW_MS };
}

/** The commit the last try of a piece handed over. The try after it begins there, so a save with this base is newer than it, and one with another base is older. */
export const lastHead = (rows: readonly unknown[], id: string): string | undefined => rows.map(r => r as BookRow).filter(r => r.envelope === id && r.head).at(-1)?.head;
const DONE: readonly string[] = ['taken', 'said', 'agreed', 'objected', 'answered'];
/** Only what HQ itself can stand for: a finished piece counts when its commit is here. The rest is done again, and its tries stay as they were. */
export function estateOf(book: CarryBook): Estate {
  const kept = book.kept ?? {}, here = (r: BookRow) => !!r.head && kept[r.envelope]?.includes(r.head);
  const rows = (book.rows ?? []).flatMap(row => {
    const r = row as unknown as BookRow; if (!r.head || here(r)) return [row];
    if (DONE.includes(r.settled)) return [];
    const { head: _gone, ...rest } = row; return [rest];
  });
  // A piece in the middle goes on from what its body saved last. A body that does several pieces starts again: its commit is not of one piece.
  const settled = new Set(rows.map(r => r as unknown as BookRow).filter(r => DONE.includes(r.settled)).map(r => r.envelope));
  for (const e of book.chunk.envelopes) {
    const id = envelopeId(e), s = book.saved?.[`${book.chunk.batch}-${id.slice(0, 10)}`], last = lastHead(rows, id);
    if ((e.gives ?? 'code') === 'code' && s && !settled.has(id) && (!last || s.base === last)) rows.push({ settled: 'lost', saved: true, envelope: id, head: s.head, why: `an earlier body was cut in the middle; its files are saved here${s.note ? `. It noted: ${JSON.stringify(s.note).slice(0, 900)}` : ''}` });
  }
  const jobs = Object.values(book.running).flatMap(r => r.job ? [r.job] : []);
  const commits = [...new Set([book.chunk.base, ...book.chunk.envelopes.flatMap(e => e.from ? [e.from.head] : []), ...rows.flatMap(r => (r as unknown as BookRow).head ?? []), ...book.chunk.envelopes.flatMap(e => kept[envelopeId(e)]?.at(-1) ?? []), ...jobs.map(j => j.goal.base)])];
  const questions = Object.values(book.questions ?? {}).filter(q => lastHead(rows, q.envelope) === q.head && kept[q.envelope]?.includes(q.head));
  return { turn: (book.turn ?? 1) + 1, chunk: book.chunk, rows, jobs, seats: book.seats, commits, questions };
}

/** What the unit is asked for this captain. Its work is no commit but a book: what is saved is the chunk, and the estate holds only commits HQ has. */
export const handoverAsk = (book: CarryBook, leaves: { readonly why: string }, now: number): HandoverAsk => ({ work: book.batch, turn: book.turn ?? 1, saved: { work: book.batch, base: book.chunk.base, head: book.chunk.base, turn: book.turn ?? 1, at: now }, leaving: { why: leaves.why, since: book.unheard ?? now, moves: (book.captains ?? 1) - 1 } });
/** The ports of the unit for the captain of this chunk. */
export function captainHandover(book: CarryBook, leaves: NonNullable<ReturnType<typeof captainLeaves>>, p: NextPorts & Required<Pick<NextPorts, 'place' | 'begin'>>, record: (row: HandoverRow) => void): HandoverPorts<Place> {
  // A captain that ended twice on this server gets another one.
  const here = leaves.here && book.restarted !== book.at, past = [...new Set([...book.past ?? [], book.at])], was = { at: book.at, dir: book.dir, rows: book.rows, rowsRead: book.rowsRead, past: book.past, begunAt: book.begunAt, leaseUntil: book.leaseUntil, own: book.own, restarted: book.restarted };
  let estate = estateOf(book), to: Place | null = null;
  return {
    now: p.now, ended: () => leaves.over, receive: () => true,
    place: async () => { estate = estateOf(book); const got = here ? { at: book.at, dir: book.dir } : await p.place(estate, past); if ('no' in got) throw new Error(`no place: ${got.no}`); return to = got; },
    // The book says whose turn it is before anything starts.
    own: () => {
      if (!to) return null; const turn = estate.turn;
      Object.assign(book, { turn, leaseUntil: Math.min(book.until, p.now() + LEASE_MS), begunAt: p.now(), at: to.at, dir: to.dir, ...(here ? { restarted: book.at } : { past, rows: [...estate.rows] as CarryBook['rows'], rowsRead: estate.rows.length }), ...(to.seat ? { own: to.seat } : {}) }); p.save(book); return turn;
    },
    start: (place, _saved, turn) => {
      const said = p.begin(place.at, place.dir, { batch: book.batch, captain: book.captain, until: book.leaseUntil!, turn });
      // It did not start: the turn stays taken, everything else is as before.
      if (said === true) book.captains = (book.captains ?? 1) + 1; else Object.assign(book, was);
      p.save(book); return said;
    },
    letGo: async place => { if (place.seat) await p.back([place.seat]); }, record,
  };
}
