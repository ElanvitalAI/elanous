import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { guestBookLock, GUEST_BOOK_GRAPH } from '../exec-requests/guest-book.js';
import { POSTERS_GRAPH } from '../exec-requests/guest-posters.js';
import { TOAST_GRAPH } from '../exec-requests/guest-toast.js';
import { TRANSLATION_GRAPH } from '../exec-requests/guest-translation.js';
import { GUEST_DRAWING_GRAPH } from '../exec-requests/guest-drawing.js';
import { HOUSE_ANSWER } from '../exec-requests/house-answer.js';
import { INTERNET_AWAY, NO_ANSWER } from '../exec-requests/ask-model.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { guestRequests } from './erase-guests.js';

type Kinds = { book: number; toast: number; translation: number; drawing: number; house: number; unknown: number };
type FailureCounts = { internet: number; noAnswer: number; unknown: number };
type Counts = { periods: number; total: number; done: number; failed: number; unfinished: number; kinds?: Kinds; failures?: FailureCounts };
const kindKeys = ['book', 'toast', 'translation', 'drawing', 'house', 'unknown'] as const;
const emptyKinds = (): Kinds => ({ book: 0, toast: 0, translation: 0, drawing: 0, house: 0, unknown: 0 });
const reportPath = (root: string) => join(root, 'device-door', 'guest-report.json');

function readCounts(root: string): Counts | undefined {
  let raw: string;
  try { raw = readFileSync(reportPath(root), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('The saved guest report is unreadable.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The saved guest report is unreadable.');
  const r = value as Record<string, unknown>;
  const keys = ['periods', 'total', 'done', 'failed', 'unfinished'];
  if (Object.keys(r).some(k => !keys.includes(k) && k !== 'kinds' && k !== 'failures') || keys.some(k => !Number.isSafeInteger(r[k]) || (r[k] as number) < 0)
    || (r.done as number) + (r.failed as number) + (r.unfinished as number) !== r.total) throw new Error('The saved guest report is unreadable.');
  if ('kinds' in r) {
    const kinds = r.kinds;
    if (!kinds || typeof kinds !== 'object' || Array.isArray(kinds) || Object.keys(kinds).length !== kindKeys.length
      || kindKeys.some(k => !Number.isSafeInteger((kinds as Kinds)[k]) || (kinds as Kinds)[k] < 0 || (kinds as Kinds)[k] > (r.total as number))) throw new Error('The saved guest report is unreadable.');
  }
  if ('failures' in r) {
    const failures = r.failures as FailureCounts;
    if (!failures || typeof failures !== 'object' || Array.isArray(failures) || Object.keys(failures).length !== 3
      || (['internet', 'noAnswer', 'unknown'] as const).some(k => !Number.isSafeInteger(failures[k]) || failures[k] < 0)
      || failures.internet + failures.noAnswer + failures.unknown !== r.failed) throw new Error('The saved guest report is unreadable.');
  }
  return r as Counts;
}

/** Captures a numeric snapshot of closed guest-day requests before erasure, under the erase lock. */
export function guestReport(root: string): string {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return withFileLockSync(guestBookLock(root), () => {
    const allRequests = guestRequests(root); // also validates the complete guest-day history
    let intervals: Array<{ since: string; until: string }> = [];
    try { intervals = JSON.parse(readFileSync(join(root, 'device-door', 'guest-day-intervals.json'), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const periods = intervals.length, last = intervals.at(-1);
    const requests = last ? allRequests.filter(request => {
      const at = Date.parse(request.createdAt);
      return at >= Date.parse(last.since) && at <= Date.parse(last.until);
    }) : [];
    let counts: Counts = { periods, total: requests.length, done: 0, failed: 0, unfinished: 0, kinds: emptyKinds(), failures: { internet: 0, noAnswer: 0, unknown: 0 } };
    for (const request of requests) {
      // Only known system graph IDs become labels; arbitrary graph IDs and all guest text stay out.
      const seen = new Set<keyof Kinds>();
      for (const seat of request.seats) {
        if (seat.graphId === GUEST_BOOK_GRAPH) seen.add('book');
        else if (seat.graphId === TOAST_GRAPH) seen.add('toast');
        else if (seat.graphId === TRANSLATION_GRAPH) seen.add('translation');
        else if (seat.graphId === GUEST_DRAWING_GRAPH || seat.graphId === POSTERS_GRAPH) seen.add('drawing');
        else if (seat.graphId === HOUSE_ANSWER) seen.add('house');
        else seen.add('unknown');
      }
      if (!seen.size) seen.add('unknown');
      for (const kind of seen) counts.kinds![kind]++;
      switch (request.status) {
        case 'done': counts.done++; break;
        case 'failed': {
          counts.failed++;
          // Exact system messages only: never copy a free-form reason into the aggregate.
          const reason = request.summary;
          if (reason === INTERNET_AWAY) counts.failures!.internet++;
          else if (reason === NO_ANSWER) counts.failures!.noAnswer++;
          else counts.failures!.unknown++;
          break;
        }
        case 'planning':
        case 'running': counts.unfinished++; break;
        default: throw new Error('A guest request has an unknown status; no report was made.');
      }
    }
    const prior = readCounts(root);
    // A cut during erasure must not replace the last complete snapshot with a partial remainder.
    if (prior && prior.periods === periods && counts.total < prior.total) counts = prior;
    else if (periods > 0) {
      const path = reportPath(root), temp = `${path}.${randomUUID()}.tmp`;
      mkdirSync(join(root, 'device-door'), { recursive: true, mode: 0o700 });
      try { writeFileSync(temp, JSON.stringify(counts) + '\n', { flag: 'wx', mode: 0o600 }); renameSync(temp, path); }
      finally { rmSync(temp, { force: true }); }
    }
    const k = counts.kinds;
    const kinds = k ? `Kinds: guest book ${k.book}; toast ${k.toast}; translation ${k.translation}; drawing ${k.drawing}; house answer ${k.house}; unknown ${k.unknown}. A wish may have more than one kind.` : 'Kinds are unavailable in the earlier saved report.';
    const f = counts.failures;
    const failures = f ? `Failure reasons: internet unavailable ${f.internet}; model no answer ${f.noAnswer}; unknown ${f.unknown}.` : 'Failure reasons are unavailable in the earlier saved report.';
    return `Guest wishes captured from closed days: ${counts.total}; done: ${counts.done}; failed: ${counts.failed}; not ended: ${counts.unfinished}. ${kinds} ${failures} Refusal and wait details are unavailable. If not captured before erasure, earlier wishes are unknown.`;
  }, { breakDeadHolder: true, staleMs: Infinity });
}
