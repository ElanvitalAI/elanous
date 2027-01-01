// ENDED-BATCHES-LEAVE-THE-LEDGER — batches that ended long ago live beside ledger.json, not in it.
//
// S: every step of the conductor, every loan of a seat and every renewal reads the whole ledger and writes it back, one after the other.
// C: 12-29 it was 113 MB. 27,222 of its 27,246 batches had ended, 21,000 of them more than two days before; a renewal of a seat waited 289 s for its turn.
// Q: how do they leave without being lost, and without every reader learning about files?
// A: once an hour the ended rows older than `ledger.ended_batch_hours` are written to one file per day beside the ledger, read back, and only then taken out.
//    A look-up by id (`l.batches[id]`) still finds them: it reads that one row. A walk over `l.batches` meets only the rows of the last days; whoever needs
//    the older ones as well asks `endedRows` or `withEnded`. A row that somebody looked up and changed goes back into the ledger with the next save.
// 세 얼굴: 관측 = the events `batches-beside` / `batches-beside-failed`, `endedAway` in the ledger / 판단 근거 = the state and age of the row / 수복 = what cannot be
// written, read back or copied stays in the ledger and is tried again an hour later; nothing is ever deleted.
import { appendFileSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BatchRow, GoalRow, Ledger } from './graph-nodes.js';

type Batches = Record<string, BatchRow>;
/** What left the ledger, as numbers: they are asked for every round, and nobody should open the files for them. */
export interface EndedAway { n: number; goals: number; states: Record<string, number>; /** the last look */ at: string }

const HOUR = 3_600_000;
export const endedDir = (dir: string): string => join(dir, 'ended-batches');
/** The ledger as it was before the first batch left it. */
export const beforeFirstMove = (dir: string): string => join(dir, 'ledger-before-ended-batches.json');
/** The day is in the id itself (`fc-202612291005-…`), so a look-up needs no list of all of them. */
const dayOf = (id: string): string => { const m = /^fc-(\d{4})(\d{2})(\d{2})\d{4}-/.exec(id); return m ? `${m[1]}-${m[2]}-${m[3]}` : 'other'; };
const dayFile = (dir: string, day: string): string => join(endedDir(dir), `${day}.tsv`);

// One line per batch: id, its goals, the row. The first two are read without the third. A later line of the same id replaces an earlier one.
const NEWLINE = 10, TAB = 9; // not-policy: the bytes of the file format
const lineOf = (b: BatchRow): string => `${b.id}\t${JSON.stringify(b.goals ?? [])}\t${JSON.stringify(b)}\n`;
interface Line { id: string; goals: string; from: number; to: number }
function linesOf(buf: Buffer): Line[] {
  const out: Line[] = [];
  for (let at = 0; at < buf.length;) {
    let end = buf.indexOf(NEWLINE, at); if (end < 0) end = buf.length;   // a line that a cut left unfinished: its batch is still in the ledger
    const a = buf.indexOf(TAB, at), b = a < 0 || a > end ? -1 : buf.indexOf(TAB, a + 1);
    if (b > 0 && b < end && buf[end - 1] === 125 /* } */) out.push({ id: buf.toString('utf8', at, a), goals: buf.toString('utf8', a + 1, b), from: b + 1, to: end }); // not-policy: a whole row ends with a brace
    at = end + 1;
  }
  return out;
}
const rowAt = (buf: Buffer, l: Line): BatchRow => JSON.parse(buf.toString('utf8', l.from, l.to)) as BatchRow;
function readDay(path: string): Buffer | null {
  try { return existsSync(path) ? readFileSync(path) : null; }
  catch (e) { console.error(`fleet-conductor: the ended batches in ${path} are not readable: ${String(e).slice(0, 160)}`); return null; }
}

/** Where each row of a day begins. A day file only grows, so its size says whether this is still so. */
const indexes = new Map<string, { size: number; rows: Map<string, Line> }>();
function find(dir: string, id: string): BatchRow | undefined {
  const path = dayFile(dir, dayOf(id));
  try {
    const size = existsSync(path) ? statSync(path).size : 0;
    if (!size) return undefined;
    let index = indexes.get(path), buf: Buffer | null = null;
    if (index?.size !== size) { buf = readFileSync(path); indexes.set(path, index = { size: buf.length, rows: new Map(linesOf(buf).map(l => [l.id, l])) }); }
    const line = index.rows.get(id);
    if (!line) return undefined;
    return buf ? rowAt(buf, line) : rowFrom(path, line);
  } catch (e) { console.error(`fleet-conductor: the ended batch ${id} is not readable (${path}): ${String(e).slice(0, 160)}`); return undefined; }
}
function rowFrom(path: string, l: Line): BatchRow {
  const { openSync, readSync, closeSync } = require('node:fs') as typeof import('node:fs');
  const fd = openSync(path, 'r'), buf = Buffer.alloc(l.to - l.from);
  try { readSync(fd, buf, 0, buf.length, l.from); } finally { closeSync(fd); }
  return JSON.parse(buf.toString('utf8')) as BatchRow;
}

/** The rows that were looked up through a `batches` object, each with a name for its text at that time: a changed one goes back into the ledger. */
interface Taken { row: BatchRow; was: string; state: string; goals: number }
interface Behind { dir: string; taken: Map<string, Taken | null> }
const nameOf = (b: BatchRow): string => { const text = JSON.stringify(b); return `${text.length}:${Bun.hash(text)}`; };
const taking = (row: BatchRow): Taken => ({ row, was: nameOf(row), state: row.state, goals: row.goals?.length ?? 0 });
const behind = new WeakMap<object, Behind>();

/** `batches[id]` and `id in batches` also find a row that left. Walks (`Object.values`, spread, JSON) see only what is in the ledger. */
export function openEnded<T extends object>(dir: string, batches: T): T {
  if (behind.has(batches) || !existsSync(endedDir(dir))) return batches;
  const mine: Behind = { dir, taken: new Map() };
  const look = (id: string | symbol): BatchRow | undefined => {
    if (typeof id !== 'string' || !id.includes('-')) return undefined;   // every id of a batch has one; `toJSON`, `then` and the like have none
    let had = mine.taken.get(id);
    if (had === undefined) { const row = find(dir, id); mine.taken.set(id, had = row ? taking(row) : null); }
    return had?.row;
  };
  Object.setPrototypeOf(batches, new Proxy(Object.create(Object.prototype) as object, {
    get: (t, id, self) => look(id) ?? Reflect.get(t, id, self),
    has: (t, id) => look(id) !== undefined || Reflect.has(t, id),
  }));
  behind.set(batches, mine);
  return batches;
}

function count(away: EndedAway, b: { state: string; goals: number }, by: 1 | -1): void {
  away.n += by; away.goals += by * b.goals; away.states[b.state] = (away.states[b.state] ?? 0) + by;
}
/** A row that was looked up and changed since is a row of the ledger again. */
export function takeBack(l: Ledger): void {
  const mine = behind.get(l.batches);
  for (const [id, had] of mine?.taken ?? []) {
    if (!had || nameOf(had.row) === had.was) continue;
    if (!Object.hasOwn(l.batches, id)) { l.batches[id] = had.row; if (l.endedAway) count(l.endedAway, had, -1); }
    mine!.taken.delete(id);
  }
}

const ENDED: readonly string[] = ['harvested', 'refused', 'lost'], FINAL: readonly string[] = ['done', 'failed', 'carded'];
const endedAt = (b: BatchRow): number => Date.parse(b.finishedAt ?? b.lostAt ?? b.at);
/** Nobody will change this row again, and no walk over the ledger still looks for it. */
function mayLeave(b: BatchRow, inUse: ReadonlySet<string>, before: number): boolean {
  if (!ENDED.includes(b.state) || !(endedAt(b) < before) || inUse.has(b.id)) return false;
  if (b.versionTrial) return false;                                       // the trials of a version are counted however old they are (versionState)
  if (Object.keys(b.proposals ?? {}).length) return false;                // a comment on the pull request may still be owed (pr-book)
  return !b.outcomes?.some(o => o.class === 'handed-over' || (o.cause === 'unnamed' && !o.told));   // not settled, or not told (settleOutcomes)
}

/** Takes the old ended rows out of `l`, at most once an hour. Written beside and read back first: a process that dies at any point leaves every row in the
 *  ledger, beside it, or in both. `ledger` = the file, copied once before the first row leaves it. */
export function moveEnded(o: { dir: string; ledger: string; now: Date; hours: number; say: (row: Record<string, unknown>) => void; append?: typeof appendFileSync }, l: Ledger): void {
  takeBack(l);
  if (!(o.hours > 0) || (l.endedAway && +o.now - Date.parse(l.endedAway.at) < HOUR)) return;
  const inUse = new Set(Object.values(l.goals).filter((g: GoalRow) => g.batch && !FINAL.includes(g.status)).map(g => g.batch!)), before = +o.now - o.hours * HOUR;
  const days = new Map<string, BatchRow[]>();
  for (const [id, b] of Object.entries(l.batches)) if (b.id === id && mayLeave(b, inUse, before)) { const day = dayOf(id); days.set(day, [...days.get(day) ?? [], b]); }
  if (!days.size) { if (l.endedAway) l.endedAway.at = o.now.toISOString(); return; }
  const t0 = Date.now(), away: EndedAway = l.endedAway ?? { n: 0, goals: 0, states: {}, at: '' };
  let moved = 0; const failed: string[] = [];
  try { keepOneCopy(o.dir, o.ledger); mkdirSync(endedDir(o.dir), { recursive: true }); }
  catch (e) { o.say({ kind: 'batches-beside-failed', why: String(e).slice(0, 200) }); l.endedAway = { ...away, at: o.now.toISOString() }; return; }
  for (const [day, rows] of days) try {
    writeDay(dayFile(o.dir, day), rows, o.append ?? appendFileSync);
    openEnded(o.dir, l.batches);
    for (const b of rows) {
      const left = taking(b);
      count(away, left, 1); moved++;
      behind.get(l.batches)!.taken.set(b.id, left);   // whoever still holds the row may change it: then it comes back
      delete l.batches[b.id];
    }
  } catch (e) { failed.push(day); o.say({ kind: 'batches-beside-failed', day, rows: rows.length, why: String(e).slice(0, 200) }); }
  l.endedAway = { ...away, at: o.now.toISOString() };
  if (moved) o.say({ kind: 'batches-beside', moved, days: days.size - failed.length, left: Object.keys(l.batches).length, beside: away.n, ms: Date.now() - t0 });
}

function keepOneCopy(dir: string, ledger: string): void {
  const copy = beforeFirstMove(dir);
  if (existsSync(copy) || !existsSync(ledger)) return;
  const tmp = `${copy}.${process.pid}.tmp`;
  mkdirSync(dirname(copy), { recursive: true });
  copyFileSync(ledger, tmp, constants.COPYFILE_FICLONE);   // on a disk that can, it takes no room and no time
  if (statSync(tmp).size !== statSync(ledger).size) throw new Error('the copy of the ledger is not whole');
  renameSync(tmp, copy);
}
/** Adds the rows to the day and reads the file again. Throws unless every row is there as it was given. */
function writeDay(path: string, rows: readonly BatchRow[], append: typeof appendFileSync): void {
  const old = existsSync(path) ? readFileSync(path) : null;
  // After a cut the last line may be half a row. The next one begins on its own line.
  append(path, `${old?.length && old[old.length - 1] !== NEWLINE ? '\n' : ''}${rows.map(lineOf).join('')}`, { flush: true });
  const buf = readFileSync(path), at = new Map(linesOf(buf).map(l => [l.id, l]));
  for (const b of rows) { const l = at.get(b.id); if (!l || buf.toString('utf8', l.from, l.to) !== JSON.stringify(b)) throw new Error(`${b.id} did not read back`); }
}

/** A batch is placed on the day of its id and ends hours later, now and then a day or two. */
const DAYS_BEFORE = 7; // not-policy: only how many files are opened too many
export interface Asked { /** ended or placed after this moment */ since?: number; /** with one of these goals */ goals?: ReadonlySet<string>; /** its text has one of these words */ words?: readonly string[] }
/** The rows that left the ledger, for the readers that go back further than the ledger does. Without a question: all of them. */
export function endedRows(dir: string, asked: Asked = {}): BatchRow[] {
  let days: string[];
  try { days = readdirSync(endedDir(dir)).filter(f => f.endsWith('.tsv')).map(f => f.slice(0, -4)).sort(); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`fleet-conductor: the ended batches are not readable: ${String(e).slice(0, 160)}`); return []; }
  const first = asked.since !== undefined && Number.isFinite(asked.since) && asked.since > 0 ? new Date(asked.since - DAYS_BEFORE * 24 * HOUR).toISOString().slice(0, 10) : '';
  const out = new Map<string, BatchRow>();
  for (const day of days) {
    if (first && day !== 'other' && day < first) continue;
    const buf = readDay(dayFile(dir, day));
    if (!buf || (asked.words && !asked.words.some(w => buf.includes(w)))) continue;
    for (const l of new Map(linesOf(buf).map(l => [l.id, l])).values()) try {
      if (asked.goals && !(JSON.parse(l.goals) as string[]).some(g => asked.goals!.has(g))) continue;
      if (asked.words) { const text = buf.toString('utf8', l.from, l.to); if (!asked.words.some(w => text.includes(w))) continue; }
      const b = rowAt(buf, l);
      if (asked.since === undefined || !(Math.max(endedAt(b) || 0, Date.parse(b.at) || 0) < asked.since)) out.set(l.id, b);
    } catch (e) { console.error(`fleet-conductor: the ended batch ${l.id} is not readable: ${String(e).slice(0, 160)}`); }
  }
  return [...out.values()];
}
/** The rows of the ledger and, of those that left it, the ones asked for. What the ledger has is newer. */
export function withEnded<T extends object>(dir: string, batches: Record<string, T>, asked: Asked = {}): Record<string, T> {
  return { ...Object.fromEntries(endedRows(dir, asked).map(b => [b.id, b as unknown as T])), ...batches };
}
