// TRIAGE-STOPS-SAME-FAILURE — 12-24: 60 heads failed the same way 673 times between 04:00 and 10:20, because every triage run began each of them anew.
// A step that failed the same way on the same head for the allowed number of times waits for a new head. A failure of the moment never counts.
// The cause may also lie in our own tools (three drafts, «unknown flag: --repo»): after `againHours`, or once another build runs, it gets one more try.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RepeatFailure { readonly head: string; readonly step: string; readonly why: string; readonly n: number;
  /** When it last failed so, and the build that ran then. */ readonly at: string; readonly build?: string }
export type RepeatFailures = Record<string, RepeatFailure>;

/** Steps that begin the same work again. A close is not one: what protects a PR from it can end without a new commit. */
const STEPS = new Set(['queue', 'repair', 'merge-regate', 'pregate']);
/** The network, GitHub's budget, a missing door, no time or no room: the next run may well get through. */
const OF_THE_MOMENT = /time(?:d)?[ -]?out|ETIMEDOUT|ECONN|EAI_AGAIN|\bnetwork\b|could not resolve host|connection (?:refused|reset)|HTTP 5\d\d|rate limit|cooldown|gh-governor|\bbudget\b|unavailable|already (?:queued|landing)|\bno (?:time|room|space left)\b|ENOSPC|\bindex\.lock\b/i;
/** The same cause reads the same: numbers, commits and long tails do not make it another one. */
const causeOf = (why: string): string => why.replace(/[0-9a-f]{7,40}\b/gi, '#').replace(/\d+/g, '#').replace(/\s+/g, ' ').slice(0, 160);

export interface RepeatRule { readonly max: number; readonly againHours: number; readonly now: Date; readonly build?: string }
/** Why this step waits, or null when it may run. */
export function failedAlike(book: RepeatFailures, pr: number, head: string, step: string, rule: RepeatRule): string | null {
  const f = book[pr];
  if (!f || f.head !== head || f.step !== step || f.n < rule.max) return null;
  if (rule.build && f.build && rule.build !== f.build) return null;
  const again = Date.parse(f.at) + rule.againHours * 3_600_000;
  return again > rule.now.getTime() ? `Failed ${f.n} times alike on this head; waits for a new head, another build or ${new Date(again).toISOString()}: ${f.why}` : null;
}

/** The book after one run. A waiting row keeps its entry; another result, another head or another cause starts over; a PR no longer open leaves. */
export function noteFailures(book: RepeatFailures, rows: readonly { pr: number; head: string; cls: string; state: string; why: string }[], open: ReadonlySet<number>, rule: Pick<RepeatRule, 'now' | 'build'>): RepeatFailures {
  const next: RepeatFailures = {};
  for (const [pr, f] of Object.entries(book)) if (open.has(Number(pr))) next[pr] = f;
  for (const r of rows) {
    const had = next[r.pr];
    if (r.state === 'failed' && STEPS.has(r.cls)) {
      if (OF_THE_MOMENT.test(r.why)) continue;
      const why = causeOf(r.why);
      next[r.pr] = { head: r.head, step: r.cls, why, n: had && had.head === r.head && had.step === r.cls && had.why === why ? had.n + 1 : 1, at: rule.now.toISOString(), ...(rule.build ? { build: rule.build } : {}) };
    } else if (had && (had.head !== r.head || ['queued', 'launched', 'closed'].includes(r.state))) delete next[r.pr];
  }
  return next;
}

const file = (home: string) => join(home, 'pr-triage-failures.json');
/** A missing or broken book stops nothing: every step may run. */
export function readFailures(home: string): RepeatFailures {
  try {
    const v = JSON.parse(readFileSync(file(home), 'utf8')) as RepeatFailures;
    return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, f]) => f && typeof f.head === 'string' && typeof f.step === 'string' && typeof f.why === 'string' && Number.isFinite(Date.parse(f.at)) && Number.isInteger(f.n))) : {};
  } catch { return {}; }
}
export function writeFailures(home: string, book: RepeatFailures): void {
  mkdirSync(home, { recursive: true });
  const tmp = `${file(home)}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(book)); renameSync(tmp, file(home));
}
