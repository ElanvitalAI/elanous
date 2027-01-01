// CAPTAIN-SPREADS-GRIDS. S: one captain works off one chunk, and HQ replaces it when its server goes (./carry.ts). C: a large job had one captain only;
// the shared-job book beside it (./shared-job.ts) had no caller, so no real order was ever split over captains. Q: how does one order run on several
// servers and come back as one result? A: pieces that write the same files stay together, each captain gets a chunk of its own on a server none of the
// others is on, HQ carries them side by side, and what they finished becomes one commit that is checked once more as a whole.
// Observe = one `union-job` row (union-receipts.jsonl) and the chunk books · judge = every piece has one result, the joined commit, the check ·
// recover = a cut server costs its open pieces only (../grid/next-captain.ts); what no captain finished goes out once more in a changed shape, with its reason.
import type { Chunk } from './captain-live.js';
import type { CarryBook } from './carry.js';
import { sameFileGroups } from './captain.js';
import { envelopeId, type WorkEnvelope } from './envelope.js';
import { BOTH_REFUSED } from './kept-by-guard.js';

export interface JobAsk {
  /** plain name, the stem of the chunks */ readonly name: string; readonly base: string; readonly envelopes: readonly WorkEnvelope[];
  readonly captains: number; /** bodies on the captain's own server, and on seats elsewhere */ readonly places: number; readonly want: number; readonly tries: number;
  readonly minutes: number; /** M2: the captain makes up to so many elans, and they work side by side */ readonly elans?: number; /** M3: kinds of bodies, the lightest first */ readonly bodies?: readonly string[]; /** the first body is stopped after so many minutes, so that another kind has to take over */ readonly stopFirstAfterMin?: number; /** the server of the first captain is taken away once a piece is finished or the captain works for so many minutes */ readonly cutAfterMin?: number;
}
export interface JobPiece { readonly envelope: string; readonly do: string; readonly result: 'taken' | 'agreed' | 'already' | 'answered' | 'open'; readonly head?: string; readonly words?: string; readonly batch: string; readonly why?: string }
export interface JobRow {
  readonly kind: 'union-job'; readonly name: string; readonly at: string; readonly captains: number; readonly pieces: readonly JobPiece[]; readonly servers: number; readonly replaced: number;
  /** pieces with two finished results of different commits */ readonly doubled: number; /** pieces that ended open and nobody says why */ readonly noCause: number; readonly head: string | null; readonly minutes: number;
  /** a changed shape stands here with its reason; it changes once */ readonly shape?: { readonly why: string; readonly from: number; readonly to: number }; readonly cut?: { readonly server: string; readonly finishedBefore: number };
  /** pieces another kind of body went on with, each with the reason */ readonly moves?: ReturnType<typeof bodyMoves>;
  readonly whole: number; readonly ended: number; readonly ok: boolean; /** nobody looked at the whole: every piece has a result, and that is all that is known */ readonly unchecked?: true; readonly check?: { readonly ok: boolean; readonly why: string };
}
export interface JobPorts {
  readonly now: () => number;
  /** carries one chunk until its captain has ended. `apart` = the chunks whose captains must be on other servers */ readonly carry: (chunk: Chunk, o: { readonly want: number; readonly until: number; readonly apart: readonly string[]; readonly without: readonly string[]; readonly cutAfterMin?: number; /** what an earlier chunk of this job left of these pieces */ readonly had?: Had }) => Promise<CarryBook>;
  /** one commit that holds both, or null when they do not fit */ readonly join: (one: string, other: string) => string | null;
  /** the whole result, by checks the bodies were not told of */ readonly check?: (head: string | null, pieces: readonly JobPiece[]) => Promise<{ readonly ok: boolean; readonly why: string }>;
  readonly say?: (row: unknown) => void;
}
const FINISHED = ['taken', 'agreed', 'already', 'answered'] as const;
type Finished = typeof FINISHED[number];
const finished = (x: unknown): x is Finished => FINISHED.includes(x as Finished);

/** Pieces that write the same files stay in one grid. The largest group goes first, to the captain with the fewest pieces. */
export function splitJob(envelopes: readonly WorkEnvelope[], captains: number): WorkEnvelope[][] {
  const groups = sameFileGroups(envelopes).sort((a, b) => b.length - a.length), parts: WorkEnvelope[][] = Array.from({ length: Math.max(1, Math.min(captains, groups.length)) }, () => []);
  for (const g of groups) parts.reduce((least, p) => p.length < least.length ? p : least).push(...g);
  return parts.filter(p => p.length);
}
const DOER = { make: 'builder', verify: 'checker', research: 'researcher' } as Readonly<Record<string, string>>;
/** The elans of a chunk: one for each piece of work that can go on by itself, named after what it does. The rest of an elan is in its pieces: skills, the lessons of
 *  earlier jobs of the same kind (./lessons.ts), and the conditions under which it is done. */
export function elansFor(envelopes: readonly WorkEnvelope[], most: number): NonNullable<Chunk['elans']> {
  const groups = sameFileGroups(envelopes), n = Math.min(groups.length, most), taken = new Set<string>();
  return Array.from({ length: n }, (_, i) => {
    const mine = groups.filter((_g, k) => k % n === i).flat(), first = mine[0]!, doer = DOER[first.verb ?? 'make'] ?? `${first.verb} worker`, plain = first.write[0] ? `${doer} of ${first.write[0]}` : doer;
    let role = plain; for (let k = 2; taken.has(role); k++) role = `${plain} ${k}`; taken.add(role);
    return { role, name: `${doer}-${i + 1}`, envelopes: mine.map(e => envelopes.indexOf(e)) };
  });
}
/** Pieces that another kind of body went on with, and why, as the captain's book has it. */
export function bodyMoves(books: readonly CarryBook[]): { envelope: string; from: string; to: string; why: string }[] {
  return books.flatMap(b => b.chunk.envelopes.flatMap(e => { const id = envelopeId(e), ran = (b.rows ?? []).filter(r => r.envelope === id && typeof r.body === 'string'); return ran.flatMap((r, i) => i && r.body !== ran[i - 1]!.body ? [{ envelope: id, from: String(ran[i - 1]!.body), to: String(r.body), why: String(r.why ?? '') }] : []); }));
}
/** How many captains the next job may have: one step wider than the widest job of which enough pieces ended with a result, else as wide as before. */
export function nextWidth(rows: readonly { readonly kind?: string; readonly captains?: number; readonly whole?: number; readonly ended?: number }[], widths: readonly number[], share: number): number {
  let open = 0;
  while (open < widths.length - 1) {
    const last = rows.filter(r => r.kind === 'union-job' && (r.captains ?? 0) > (open ? widths[open - 1]! : 0) && (r.captains ?? 0) <= widths[open]!).at(-1);
    if (!last || !last.whole || (last.ended ?? 0) < share * last.whole) break;
    open++;
  }
  return widths[open]!;
}
/** What the book of one chunk says about each of its pieces. The last word of a piece counts. */
export function piecesOf(book: CarryBook): { pieces: JobPiece[]; doubled: number } {
  let doubled = 0;
  const left = new Map((book.end?.left ?? []).concat(book.end?.read.map(r => ({ envelope: r.envelope, do: r.do, why: r.why })) ?? []).map(x => [x.envelope, x.why]));
  const pieces = book.chunk.envelopes.map((e): JobPiece => {
    const id = envelopeId(e), rows = (book.rows ?? []).filter(r => r.envelope === id && typeof r.settled === 'string' && r.settled !== 'unread'), done = rows.filter(r => finished(r.settled)), last = done.at(-1);
    if (new Set(done.map(r => String(r.head ?? r.settled))).size > 1) doubled++;
    const base = { envelope: id, do: e.do.split('\n')[0]!, batch: book.batch };
    // The yes of a reader is a row of its own; the words stand in the row before it.
    const words = last && rows.slice(0, rows.indexOf(last) + 1).filter(r => typeof r.words === 'string').at(-1)?.words;
    // A finished piece of code counts when HQ has its commit. A server that is gone keeps nothing. Pieces on the same files share one commit, and it is kept once.
    if (last && ((e.gives ?? 'code') !== 'code' || last.settled === 'already' || typeof last.head === 'string' && Object.values(book.kept ?? {}).some(k => k.includes(last.head as string))))
      return { ...base, result: last.settled as Finished, ...(typeof last.head === 'string' ? { head: last.head } : {}), ...(typeof words === 'string' ? { words } : {}) };
    const why = left.get(id) ?? rows.map(r => r.why).filter(w => typeof w === 'string').at(-1) ?? (book.placeWaiting || !(book.captains ?? 0) ? `no captain got a place (${book.over ?? 'the time was over'})` : undefined);
    return { ...base, result: 'open', ...(typeof why === 'string' && why ? { why } : {}) };
  });
  return { pieces, doubled };
}

export type Had = Required<Pick<CarryBook, 'rows' | 'kept'>>;
/** SECOND-ROUND-READS-WHAT-IS-THERE (12-29: three pieces were done and green, only their reader could not decide, and the second round made all three again from nothing). A piece
 *  whose commit HQ holds and that waits for a yes, or got a no, goes on from that commit: the next captain asks again, or a body goes on with the reason. Its tries count anew. */
export function hadOf(books: readonly CarryBook[], open: readonly WorkEnvelope[]): Had {
  const had: Had = { rows: [], kept: {} };
  for (const id of open.map(envelopeId)) for (const b of books) {
    const own = (b.rows ?? []).filter(r => r.envelope === id), last = own.filter(r => ['said', 'objected'].includes(String(r.settled))).at(-1), says = own.filter(r => r.settled === 'said'), head = says.at(-1)?.head;
    // The row with the receipt of the body: by it the next captain looks again and asks its own question.
    const said = says.filter(r => r.head === head && r.lines).at(-1) ?? says.at(-1);
    if (!last || !said || typeof said.head !== 'string' || !b.kept?.[id]?.includes(said.head) || own.some(r => finished(r.settled))) continue;
    const { attempt: _tries, ...row } = said; had.rows.push(row, ...(last.settled === 'said' ? [] : [last])); had.kept[id] = [said.head];
  }
  return had;
}

export async function runJob(ask: JobAsk, p: JobPorts): Promise<JobRow> {
  if (!/^[\w-]{1,60}$/u.test(ask.name)) throw new Error('a job needs a plain name');
  if (!ask.envelopes.length || !(ask.captains >= 1) || !(ask.minutes > 0)) throw new Error('a job needs pieces, captains and minutes');
  // Without it the receipt of the body alone would count, and a new page was «there already» before anybody wrote it.
  const bare = ask.envelopes.find(e => e.done.some(d => d.scene === undefined && d.show === undefined)); if (bare) throw new Error(`a condition must say what shows it, or [] when a reader decides: ${bare.do.slice(0, 80)}`);
  const began = p.now(), until = began + ask.minutes * 60_000, parts = splitJob(ask.envelopes, ask.captains), books: CarryBook[] = [];
  const round = async (stem: string, chunks: readonly WorkEnvelope[][], without: readonly string[], cutAfterMin?: number, before: readonly CarryBook[] = []) => {
    const names = chunks.map((_, i) => `${ask.name}-${stem}${i + 1}`);
    // One captain that could not be carried is no end of the job: the others go on, and its pieces stay open with that reason.
    const got = await Promise.all(chunks.map(async (envelopes, i): Promise<CarryBook> => {
      const batch = names[i]!, elans = ask.elans ? elansFor(envelopes, ask.elans) : [], chunk: Chunk = { batch, captain: `${batch}-captain`, base: ask.base, places: Math.max(ask.places, elans.length), want: ask.want, tries: ask.tries, envelopes, ...(elans.length ? { elans } : {}), ...(ask.bodies ? { bodies: ask.bodies } : {}), ...(ask.stopFirstAfterMin !== undefined && stem === 'c' && i === 0 ? { stopFirstAfterMin: ask.stopFirstAfterMin } : {}) };
      const had = hadOf(before, envelopes);
      try { return await p.carry(chunk, { want: ask.want, until, apart: names.filter(n => n !== batch), without, ...(had.rows.length ? { had } : {}), ...(i === 0 && cutAfterMin !== undefined ? { cutAfterMin } : {}) }); }
      catch (error) { return { batch, captain: chunk.captain, at: '', dir: '', until, want: ask.want, chunk, seats: [], running: {}, done: [], over: String(error).slice(0, 300) }; }
    }));
    books.push(...got); return got;
  };
  const first = await round('c', parts, [], ask.cutAfterMin);
  let seen = first.map(piecesOf);
  const byId = new Map(seen.flatMap(s => s.pieces).map(x => [x.envelope, x]));
  const open = ask.envelopes.filter(e => byId.get(envelopeId(e))?.result === 'open');
  let shape: JobRow['shape'];
  // Once, inside the time of the job. The pieces that failed go to other servers, each group by itself, so that one of them no longer holds up another.
  // A piece whose child harness was refused too rests with that reason: another server would only ask the same guard again.
  const more = open.filter(e => !byId.get(envelopeId(e))?.why?.includes(BOTH_REFUSED));
  if (more.length && until - p.now() > ask.minutes * 60_000 / 4) {
    const again = splitJob(more, ask.captains > 1 ? ask.captains : more.length > 1 ? 2 : 1);
    shape = { why: more.map(e => `${e.do.split('\n')[0]!.slice(0, 80)}: ${byId.get(envelopeId(e))?.why ?? 'no cause given'}`).join(' · ').slice(0, 1200), from: parts.length, to: again.length };
    p.say?.({ job: ask.name, shape });
    const second = (await round('r', again, [...new Set(first.filter(b => piecesOf(b).pieces.some(x => x.result === 'open')).flatMap(b => [b.at, ...(b.past ?? [])]).filter(Boolean))], undefined, first)).map(piecesOf);
    for (const x of second.flatMap(s => s.pieces)) byId.set(x.envelope, x);
    seen = [...seen, ...second];
  }
  // One commit of all captains. Work of one captain is one commit already.
  let head: string | null = null; const unfit = new Set<string>();
  for (const b of books) {
    const own = b.gathered?.head; if (!own || !piecesOf(b).pieces.some(x => x.head)) continue;
    const both: string | null = head === null ? own : p.join(head, own);
    if (both) head = both; else unfit.add(b.batch);
  }
  const pieces = ask.envelopes.map(e => { const x = byId.get(envelopeId(e))!; return unfit.has(x.batch) && x.head ? { ...x, result: 'open' as const, why: 'its commit does not fit the commits of the other captains' } : x; });
  const ended = pieces.filter(x => x.result !== 'open').length, missing = pieces.some(x => x.head) && head === null;
  const check = ended === pieces.length && !missing ? await p.check?.(head, pieces) : undefined;
  const servers = new Set(books.flatMap(b => [b.at, ...(b.past ?? [])]).filter(h => h && h !== 'no-server-yet')), cut = books.map(b => b.cut).find(Boolean), moves = bodyMoves(books);
  return { kind: 'union-job', name: ask.name, at: new Date(p.now()).toISOString(), captains: parts.length, pieces, servers: servers.size, replaced: books.reduce((n, b) => n + Math.max(0, (b.captains ?? 1) - 1), 0),
    doubled: seen.reduce((n, s) => n + s.doubled, 0), noCause: pieces.filter(x => x.result === 'open' && !x.why).length, head, minutes: Math.round((p.now() - began) / 6000) / 10, ...(shape ? { shape } : {}), ...(cut ? { cut } : {}), ...(moves.length ? { moves } : {}),
    whole: pieces.length, ended, ok: check?.ok === true, ...(check ? { check } : ended === pieces.length && !missing ? { unchecked: true as const } : {}) };
}
