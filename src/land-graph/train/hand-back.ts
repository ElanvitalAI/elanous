import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { withFileLockSync } from '../../storage/file-lock.js';

/** HAND-BACK (DIRECTOR 12-24). S: the hand line leaves the system's share alone. Q: what when the system stands still? Each PR in the share waited for as long as
 *  it stood: 0 landings in 70 minutes on 12-24, and the more the system owns the more waits. A: the hand line asks about a PR when it is ready to merge it
 *  (`eln land train share <pr>@<head>`). Not landed `hand_back_min` minutes after the first question, the PR is the hand line's, for this head and for good.
 *  A PR the desk is measuring, or has measured GREEN, waits up to twice as long, and one the system took into its queue has the same minutes from then on, once.
 *  (On 12-24 12 of 34 PRs were taken back with the system's own GREEN, #54239 four minutes after it.) So nobody waits more than three times the minutes.
 *  One that is aboard a train stays there, for the same minutes after it left.
 *  While no train leaves and a PR stands in the queue, half of the minutes are enough for all. A version change of the worker is no standing still.
 *  HELD-IS-NOT-LATE: while a land hold stands, neither line may land the PR, so its minutes start when the hold ends. (On 12-24 8 of 49 were handed back for
 *  the minutes they had been held.)
 *  Observation: `train.handed-back` with the last thing the system said about it. Decision: the first question's time, or the first intake after it. Recovery: a new head is the system's. */
export const HANDED_BACK = 'handed-back';
interface Row { head: string; askedAt: number; /** the system took it into its queue */ inAt?: number; backAt?: number; urgentBack?: boolean }
type Book = Record<string, Row>;
const KEEP_MS = 7 * 86_400_000, TAIL = 8 * 1024 * 1024;   // not-policy: how long a question without a hand-back is kept (a handed-back head stays), how far back a reason is looked for
const bookFile = (stateRoot: string): string => join(stateRoot, 'land-graph', 'hand-back.json');
/** A damaged book throws: whoever asked treats the PR as unread, and neither line lands it on a guess. */
function book(stateRoot: string): Book {
  try { return JSON.parse(readFileSync(bookFile(stateRoot), 'utf8')) as Book; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw e; }
}
const same = (a: string, b: string): boolean => a.startsWith(b) || b.startsWith(a);

export function handedBack(stateRoot: string, pr: number, head: string): boolean {
  const all = book(stateRoot), row = all[pr];
  return row?.backAt !== undefined && same(row.head, head) || urgentBackIn(all, pr, head);
}
const urgentBackIn = (all: Book, pr: number, head: string): boolean => Object.entries(all).some(([key, row]) => key.startsWith(`urgent:${pr}:`) && row.urgentBack === true && row.backAt !== undefined && same(row.head, head));
export function urgentHandedBack(stateRoot: string, pr: number, head: string): boolean {
  return urgentBackIn(book(stateRoot), pr, head);
}

/** The PRs the hand line asked about and left to the system. */
export const askedOf = (stateRoot: string): { pr: number; head: string }[] => Object.entries(book(stateRoot)).flatMap(([pr, row]) => row.backAt === undefined ? [{ pr: Number(pr), head: row.head }] : []);

/** The hand line asks for this PR · true = it takes it from now on. `atOnce` = why the system cannot land this head: then nobody waits. */
export function askHandBack(stateRoot: string, ledgerFile: string, pr: number, head: string, afterMin: number, now = Date.now(), atOnce?: string, /** the desk measures it, or has its GREEN */ measured = false, /** a land hold stands */ held = false, urgent = false): boolean {
  if (!(afterMin > 0)) return false;
  const file = bookFile(stateRoot); mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(`${file}.lock`, () => askHandBackLocked(stateRoot, ledgerFile, pr, head, afterMin, now, atOnce, measured, held, urgent), { breakDeadHolder: true });
}
function askHandBackLocked(stateRoot: string, ledgerFile: string, pr: number, head: string, afterMin: number, now: number, atOnce?: string, measured = false, held = false, urgent = false): boolean {
  if (!(afterMin > 0)) return false;
  const all = book(stateRoot), known = all[pr], row = known && same(known.head, head) ? known : atOnce ? (all[pr] = { head, askedAt: now }) : undefined;
  if (row) {
    if (row.backAt !== undefined) { if (urgent && !row.urgentBack) { row.urgentBack = true; all[`urgent:${pr}:${head}`] = { ...row }; writeJsonAtomic(bookFile(stateRoot), all); } return true; }
    if (!atOnce && held) { if (now - row.askedAt > 60_000) { all[pr] = { head, askedAt: now }; writeJsonAtomic(bookFile(stateRoot), all); } return false; }   // not-policy: one write a minute is enough
    if (!atOnce && now - row.askedAt < afterMin * 60_000) return false;
    const last = row.askedAt + (measured ? 2 : 1) * afterMin * 60_000;
    if (!atOnce && row.inAt === undefined) {
      const inAt = takenIn(ledgerFile, pr, head, row.askedAt);
      if (inAt !== undefined && inAt <= last) { row.inAt = inAt; writeJsonAtomic(bookFile(stateRoot), all); }
    }
    if (!atOnce && now < (row.inAt === undefined ? last : row.inAt + afterMin * 60_000)) return false;
    if (!atOnce && aboard(ledgerFile, pr, now - afterMin * 60_000)) return false;   // 12-24 14:18: #54708 was taken back with its check green, four minutes after it had left
    row.backAt = now;
    if (urgent) row.urgentBack = true;
    if (urgent) all[`urgent:${pr}:${head}`] = { ...row };
    mkdirSync(dirname(bookFile(stateRoot)), { recursive: true });
    writeJsonAtomic(bookFile(stateRoot), all);
    appendFileSync(ledgerFile, JSON.stringify({ at: new Date(now).toISOString(), event: 'train.handed-back', pr, head, waitedMs: now - row.askedAt, why: atOnce ?? lastWord(ledgerFile, pr) }) + '\n');
    return true;
  }
  all[pr] = { head, askedAt: now };
  mkdirSync(dirname(bookFile(stateRoot)), { recursive: true });
  writeJsonAtomic(bookFile(stateRoot), Object.fromEntries(Object.entries(all).filter(([, r]) => r.backAt !== undefined || now - r.askedAt < KEEP_MS)));
  return false;
}

/** The train reservation ledger must be readable before a timed urgent hand-back. */
export function urgentAboard(ledgerFile: string, pr: number): boolean {
  let text: string;
  try { text = readFileSync(ledgerFile, 'utf8'); } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; }
  for (const line of text.split('\n').reverse()) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>; try { row = JSON.parse(line) as Record<string, unknown>; } catch { return true; }
    if (row.event === 'train.car-left' && row.pr === pr) return false;
    if ((row.event === 'train.serve-done' || row.event === 'train.serve-crash') && Array.isArray(row.cars) && row.cars.includes(pr)) return false;
    if (row.event === 'train.take' && Array.isArray(row.prs) && row.prs.includes(pr)) return true;
  }
  return false;
}

/** Caller serializes this with train reservation using the claim lock. */
export function urgentHandBack(root: string, ledger: string, pr: number, head: string, readyAt: number, minutes: number, now: number): boolean {
  if (urgentHandedBack(root, pr, head)) return true;
  if (now - readyAt < minutes * 60_000 || urgentAboard(ledger, pr)) return false;
  return askHandBack(root, ledger, pr, head, minutes, now, 'urgent head did not board in time', false, false, true);
}

/** The end of the train ledger, its last line first. */
function tail(ledgerFile: string): string[] {
  try {
    const fd = openSync(ledgerFile, 'r');
    try {
      const { size } = fstatSync(fd), length = Math.min(size, TAIL), text = Buffer.alloc(length);
      readSync(fd, text, 0, length, size - length);
      return text.toString().split('\n').reverse();
    } finally { closeSync(fd); }
  } catch { return []; }   // no ledger yet
}
const parsed = (line: string): Record<string, unknown> => { try { return JSON.parse(line) as Record<string, unknown>; } catch { return {}; } };

/** It left with a train after `since` and that train is not done with it. A worker that died says nothing, so `since` ends the wait. */
function aboard(ledgerFile: string, pr: number, since: number): boolean {
  const its = new RegExp(`[:[,]${pr}[,\\]}]`), has = (list: unknown): boolean => Array.isArray(list) && list.includes(pr);
  for (const line of tail(ledgerFile)) {
    if (!its.test(line)) continue;
    const r = parsed(line);
    if (r.event === 'train.take' && has(r.prs)) return Date.parse(String(r.at)) > since;
    if (r.event === 'train.car-left' && r.pr === pr) return false;
    if ((r.event === 'train.serve-done' || r.event === 'train.serve-crash') && has(r.cars)) return false;
  }
  return false;
}

/** When this head first entered the system's queue after the question. */
function takenIn(ledgerFile: string, pr: number, head: string, since: number): number | undefined {
  return tail(ledgerFile).filter(line => line.includes('"train.green-intake"') && line.includes(`"pr":${pr},`)).map(parsed)
    .filter(r => r.event === 'train.green-intake' && r.pr === pr && typeof r.head === 'string' && same(r.head, head)).map(r => Date.parse(String(r.at))).filter(at => at >= since).at(-1);
}

/** THE-WORKER-STANDS: a PR that is in the system's queue now came into it half of the minutes ago, and no train left since. Then nobody waits for his own twenty
 *  (12-24 10:54 to 11:09: no train, and 34 PRs stood in line for it). '' = trains leave, or nothing waits. */
export function workerStands(ledgerFile: string, /** the PRs a train could take now */ queued: ReadonlySet<number>, afterMin: number, now = Date.now()): string {
  if (!(afterMin > 0) || !queued.size) return '';
  let since: number | undefined;
  for (const line of tail(ledgerFile)) {
    if (!/"train\.(?:take|green-intake|upgrade-restart)"/.test(line)) continue;
    const r = parsed(line);
    if (r.event === 'train.take') break;
    if (r.event === 'train.upgrade-restart') { since ??= Date.parse(String(r.at)); break; }   // what stood there before the change waits from the change on
    if (r.event === 'train.green-intake' && queued.has(Number(r.pr))) since = Date.parse(String(r.at));
  }
  const min = since === undefined ? 0 : (now - since) / 60_000;
  return min >= afterMin / 2 ? `no train left for ${Math.floor(min)} minutes while a PR was in the queue` : '';
}

/** What the system last said about this PR. */
function lastWord(ledgerFile: string, pr: number): string {
  const its = new RegExp(`"pr":${pr}[,}]`);
  for (const line of tail(ledgerFile)) {
    if (!its.test(line) || line.includes('"train.green-intake-skip"')) continue;
    const r = parsed(line); if (!r.event) continue;
    return `${String(r.event)}: ${String(r.why ?? r.detail ?? r.reason ?? r.verdict ?? '')}`.slice(0, 240);
  }
  return 'the system said nothing about it';
}
