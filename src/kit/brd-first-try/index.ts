import { causeOf, type CausePolicy, type Way } from '../fleet-conductor/failure-causes.js';
import type { GoalOutcome } from '../fleet-conductor/execution-yield.js';

export interface CompletedFirstTry {
  readonly attempts: number;
  readonly finishedAt: string;
  readonly outcome: GoalOutcome;
}

export type BrdWay = Extract<Way, 'split' | 'criteria' | 'done' | 'prerequisite'>;
export interface FirstTryReading {
  readonly first_try_pr_share: number | null;
  readonly causes: Readonly<Record<BrdWay, readonly string[]>>;
}

const CLASSES: readonly GoalOutcome['class'][] = ['continue', 'no-change', 'environment', 'pr', 'commit', 'handed-over', 'closed-with-evidence', 'verified-elsewhere', 'product-finding', 'past-promise', 'lost', 'cancelled', 'preflight', 'brain', 'worktree', 'agent-fail', 'timeout'];
const WAYS: readonly BrdWay[] = ['split', 'criteria', 'done', 'prerequisite'];

/** A null input is an unreadable ledger, not an empty ledger. Time and window come from the caller. */
export function measureFirstTries(rows: readonly CompletedFirstTry[] | null, now: Date, windowMs: number, policy: CausePolicy): FirstTryReading {
  const causes: Record<BrdWay, string[]> = { split: [], criteria: [], done: [], prerequisite: [] };
  const unknown = (): FirstTryReading => ({ first_try_pr_share: null, causes: { split: [], criteria: [], done: [], prerequisite: [] } });
  const time = now.getTime();
  if (!Array.isArray(rows) || !Number.isFinite(time) || !Number.isFinite(windowMs) || windowMs <= 0) return unknown();
  let total = 0, prs = 0;
  for (const row of rows) {
    if (!row || !Number.isInteger(row.attempts) || row.attempts < 0 || typeof row.finishedAt !== 'string') return unknown();
    const at = Date.parse(row.finishedAt);
    if (!Number.isFinite(at)) return unknown();
    if (row.attempts > 1 || at < time - windowMs || at > time) continue;
    const o = row.outcome;
    if (!o || typeof o.goal !== 'string' || !o.goal.trim() || typeof o.reason !== 'string' || !CLASSES.includes(o.class)) return unknown();
    if (o.class === 'continue' || o.class === 'cancelled') return unknown();
    total++;
    if (o.class === 'pr') { prs++; continue; }
    // A human blocker takes precedence over any otherwise actionable cause in the same answer.
    if (/\b(?:needs[- ]decision|needs? a decision|needs[- ]human|blocked on (?:access|decision)|permission denied|not permitted|EACCES|EPERM)\b/iu.test(o.reason)) continue;
    const cause = causeOf(o, policy);
    const way = policy.causes.find(c => c.cause === cause.cause)?.way;
    if (way && WAYS.includes(way as BrdWay)) causes[way as BrdWay].push(o.goal);
  }
  return { first_try_pr_share: total ? prs / total : null, causes };
}
