/**
 * LAND-NO-SPIN (b) — the loop breaker. The same subject (PR · stack pair · shard) failing for the same cause N times in a row
 * (loop_breaker.repeat_n) gets exponential backoff and ONE card with the next action; the hot loop moves on to other cars.
 * 12-05: `train.stack-retarget-failed 42560→42555` 190× every ~30 s · #42739 rebuilt 30× on one main (one shard unmeasured).
 * A different cause for the same subject starts over (it is new information); `clear` = the subject succeeded.
 * Optional JSON persistence so a serve restart does not forget the strikes.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { NoSpinPolicy } from './policy.js';

export interface Strike {
  /** strikes in a row for this subject ⊕ cause */
  readonly count: number;
  /** true = past repeat_n: the caller must not retry before `until` */
  readonly backoff: boolean;
  /** epoch ms the subject may be tried again (0 = now) */
  readonly until: number;
  /** true exactly once per subject ⊕ cause: the strike that reached repeat_n — send the ONE card now */
  readonly cardNow: boolean;
}

interface Entry { cause: string; count: number; last: number; until: number; carded: boolean }

export interface LoopBreaker {
  /** Record one failure of `subject` for `cause` at `now` (epoch ms). */
  strike(subject: string, cause: string, now: number): Strike;
  /** epoch ms until which `subject` is in backoff · 0 = free. */
  blockedUntil(subject: string, now: number): number;
  /** The subject succeeded (or left): forget it. */
  clear(subject: string): void;
  /** Read-only view (tests · status). */
  get(subject: string): Readonly<Entry> | undefined;
}

/** backoff after the k-th strike (k ≥ repeat_n) = min(base × 2^(k − repeat_n), max) seconds. */
export function backoffSec(count: number, loop: NoSpinPolicy['loop']): number {
  if (count < loop.repeatN) return 0;
  return Math.min(loop.backoffBaseSec * 2 ** Math.min(30, count - loop.repeatN), loop.backoffMaxSec);
}

export function createLoopBreaker(policy: () => NoSpinPolicy['loop'], o: { file?: string } = {}): LoopBreaker {
  const book = new Map<string, Entry>();
  if (o.file) {
    try {
      const j = JSON.parse(readFileSync(o.file, 'utf8')) as Record<string, Entry>;
      for (const [k, v] of Object.entries(j)) if (v && typeof v.count === 'number' && typeof v.cause === 'string') book.set(k, v);
    } catch { /* no book yet */ }
  }
  const save = (): void => {
    if (!o.file) return;
    try {
      mkdirSync(dirname(o.file), { recursive: true });
      const tmp = `${o.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(book)));
      renameSync(tmp, o.file);
    } catch { /* observation only — the in-memory book still breaks the loop */ }
  };
  return {
    strike(subject, cause, now) {
      const loop = policy();
      const prev = book.get(subject);
      const fresh = !prev || prev.cause !== cause || now - prev.last > loop.resetAfterSec * 1000;
      const count = fresh ? 1 : prev.count + 1;
      const wait = backoffSec(count, loop);
      const cardNow = count >= loop.repeatN && !(fresh ? false : prev.carded);
      const e: Entry = { cause, count, last: now, until: wait ? now + wait * 1000 : 0, carded: cardNow || (!fresh && prev.carded) };
      book.set(subject, e);
      save();
      return { count, backoff: wait > 0, until: e.until, cardNow };
    },
    blockedUntil(subject, now) {
      const e = book.get(subject);
      return e && e.until > now ? e.until : 0;
    },
    clear(subject) { if (book.delete(subject)) save(); },
    get: (subject) => book.get(subject),
  };
}
