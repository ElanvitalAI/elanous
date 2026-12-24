import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** One deadline for a collect pass, including every chunk of the local facts publisher.
 * Observation: main-receipt-budget; recovery: collect the remaining PRs next tick. */
export interface MainReceiptBudget { readonly clock: () => number; readonly deadlineMs: number }
function positive(name: 'main_receipt_budget_sec' | 'main_receipt_reads_keep_days'): number {
  const policy = parse(readFileSync(new URL('../../graphs/loop-agents/judge-butler/agent.yaml', import.meta.url), 'utf8')) as { policies?: Record<string, unknown> };
  const value = policy.policies?.[name];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive`);
  return value;
}
/** How long an unfinished or finished reading is kept without being used. */
export const mainReceiptReadsKeepMs = (): number => positive('main_receipt_reads_keep_days') * 24 * 60 * 60 * 1000;
export function mainReceiptBudget(clock: () => number = Date.now): MainReceiptBudget {
  const seconds = positive('main_receipt_budget_sec');
  return { clock, deadlineMs: clock() + seconds * 1000 };
}
