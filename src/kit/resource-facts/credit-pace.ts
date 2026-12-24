import type { LlmStateEvent } from '../../resource-ledger/llm-policy-events.js';
import type { Level } from './llm-accounts.js';
type LevelRow = LlmStateEvent['levels'][string];

// FUEL-BUDGET-ENFORCE (0.4.2 P0 · 합성: 시간당 소비 → 15분 안 강등·BUDGET-TIGHT): the OR spend-trend level of
// `<provider>:<account>:credits:pace` — the hourly burn vs the account's daily budget. L1 = spending per hour over
// 2 × (daily budget ÷ 24) — the cell's alarm line (하루 상한 ÷ 24 × 2). Samples come from the guardian's balance
// polls; with no window yet the level is L0 (never invented — the same fail-closed rule as the rest).
export interface PaceSample { readonly at: number; readonly balance: number }

/** Pure: the spend trend (unit/hour) over the samples — null when the window is shorter than minWindowMs or
 *  nothing dropped (no spend, no trend). A rise (top-up) resets the window's start to that sample. */
export function paceTrendPerHour(samples: readonly PaceSample[], minWindowMs: number): number | null {
  if (samples.length < 2) return null;
  const first = samples[0]!;
  const last = samples.at(-1)!;
  const windowMs = last.at - first.at;
  if (windowMs < minWindowMs) return null;
  // The window anchors at the LAST top-up (a rise) — spend after a top-up, not before it.
  let start = first;
  for (const s of samples) if (s.balance > start.balance) start = s;
  const drop = start.balance - last.balance;
  if (drop <= 0) return null;
  const hours = (last.at - start.at) / 3_600_000;
  if (hours <= 0) return null;
  return drop / hours;
}

/** Pure: when the average falls to the line if nothing more is spent (ms) — null when it is not over the line. Older samples leave the
 *  window meanwhile, so the real moment may come earlier, never later. */
export function paceClearsAt(samples: readonly PaceSample[], dailyBudget: number | null, minWindowMs: number, trendMultiple: number): number | null {
  const trend = paceTrendPerHour(samples, minWindowMs);
  if (trend === null || dailyBudget === null || dailyBudget <= 0) return null;
  const limit = (dailyBudget / 24) * trendMultiple;
  if (trend <= limit) return null;
  let start = samples[0]!;
  for (const s of samples) if (s.balance > start.balance) start = s;
  return start.at + (start.balance - samples.at(-1)!.balance) / limit * 3_600_000;
}

/** Pure: the `<provider>:<account>:credits:pace` level from the trend — L1 when over 2 × the hourly share of the
 *  daily budget, else L0. No budget / no trend → L0 (unknown never escalates). */
export function paceLevel(prev: LevelRow | undefined, samples: readonly PaceSample[], dailyBudget: number | null, now: Date, minWindowMs: number, trendMultiple: number): LevelRow {
  const at = now.toISOString();
  if (dailyBudget === null || dailyBudget <= 0) return prev ?? { level: 'L0', since: at, remainingPercent: null };
  const trend = paceTrendPerHour(samples, minWindowMs);
  const limit = (dailyBudget / 24) * trendMultiple;
  const target: Level = trend !== null && trend > limit ? 'L1' : 'L0';
  if (target === prev?.level) return prev;
  return { level: target, since: at, remainingPercent: trend !== null && dailyBudget > 0 ? Math.round((trend / dailyBudget) * 1000) / 10 : null };
}
