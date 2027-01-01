// The working file of the failure inbox keeps the newest row of each case (FAILURE-INBOX-NEWEST-ROW-ONLY).
//
// S: every reader and every writer of a case parses the whole inbox; a writer does it under the lock.
// C: each change appends a complete row. 12-28 the file was 143 MB: 153,172 rows for 14,737 cases, so nine of ten rows were read for nothing,
//    many times a minute, 0.6 GB of heap each time, on a machine that had begun to swap.
// Q: how does the file stop growing without losing a row or changing an answer?
// A: a writer that holds the lock and has just read a file of mostly replaced rows gives the whole file a second name in the folder beside it,
//    then puts a file with the newest row of each case in its place. The cases keep their order, so `failures()` answers the same.
// 세 얼굴: 관측 = debug `failure-inbox.trim` ⊕ the files in `failure-inbox-earlier/` / 판단 근거 = rows per case and size, below / 수복 = a process
//   that dies in between leaves the old file in place; one that fails says so and the inbox works on as it is.
import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import type { Failure } from './index.js';

const SMALL = 4_000_000; // not-policy: bytes · a file of this size is read in some 10 ms
const ROWS_PER_CASE = 2; // not-policy: with two rows for a case, half of the file is replaced rows

export const inboxFile = (root: string): string => join(root, 'failure-inbox.jsonl');
const earlierDir = (root: string): string => join(root, 'failure-inbox-earlier');

export interface InboxRead { readonly rows: Failure[]; /** the text of each newest row, in the order of `rows` */ readonly newest: string[]; readonly count: number; readonly bytes: number; readonly ino: number }

export function readInbox(root: string): InboxRead {
  const file = inboxFile(root);
  if (!existsSync(file)) return { rows: [], newest: [], count: 0, bytes: 0, ino: 0 };
  const { ino } = statSync(file), text = readFileSync(file);
  const rows = new Map<string, { row: Failure; line: string }>();
  let count = 0;
  for (const line of text.toString('utf8').split('\n')) {
    if (!line) continue;
    const row: Failure = JSON.parse(line);
    rows.set(row.id, { row, line }); count++;
  }
  return { rows: [...rows.values()].map(r => r.row), newest: [...rows.values()].map(r => r.line), count, bytes: text.length, ino };
}

/** Call it with the inbox lock held and with what was read under it. True = the working file was replaced. */
export function trimInbox(root: string, read: InboxRead, smallest = SMALL): boolean {
  if (read.bytes < smallest || read.count < read.newest.length * ROWS_PER_CASE) return false;
  const file = inboxFile(root), next = `${file}.${process.pid}.next`;
  try {
    const fd = openSync(next, 'w', statSync(file).mode);
    try { writeFileSync(fd, read.newest.join('\n') + '\n'); fsyncSync(fd); } finally { closeSync(fd); }
    // A lock that was held too long is taken over by age: a row that somebody added since the read must not be lost.
    const now = statSync(file);
    if (now.ino !== read.ino || now.size !== read.bytes) throw Error('the inbox changed while it was being trimmed');
    mkdirSync(earlierDir(root), { recursive: true });
    const kept = join(earlierDir(root), `${String(Date.now()).padStart(15, '0')}-${process.pid}.jsonl`); // not-policy: digits, so names sort by time
    linkSync(file, kept);
    renameSync(next, file);
    debug.log('failure-inbox.trim', 'trimmed', { rows: read.count, cases: read.newest.length, bytes: read.bytes, kept: basename(kept) }, { level: 'info' });
    return true;
  } catch (error) {
    rmSync(next, { force: true });
    debug.log('failure-inbox.trim', 'not-trimmed', { error: String(error), dir: dirname(file) }, { level: 'warn' });
    return false;
  }
}

/** The first row ever written that `is` accepts, a replaced one too. Oldest file first; the text of one file is held at a time. */
export function findInboxRow(root: string, is: (row: Failure) => boolean): Failure | undefined {
  const dir = earlierDir(root);
  const earlier = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort().map(f => join(dir, f)) : [];
  for (const file of [...earlier, inboxFile(root)]) if (existsSync(file)) for (const line of readFileSync(file, 'utf8').split('\n')) {
    const row = line && JSON.parse(line) as Failure;
    if (row && is(row)) return row;
  }
  return undefined;
}
