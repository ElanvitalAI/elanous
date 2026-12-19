import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { SelfImplementSeams } from './orchestrator.js';

type RetryPolicy = { multiplier: number; max_multiplier: number };
function retryPolicy(): RetryPolicy {
  return parse(readFileSync(new URL('../../graphs/policies/fleet-conductor.yaml', import.meta.url), 'utf8')).implement_retry;
}

export function retryFactor(policy = retryPolicy()) {
  const { multiplier, max_multiplier } = policy;
  if (!Number.isFinite(multiplier) || !Number.isSafeInteger(max_multiplier) || max_multiplier < 2)
    throw Error('Invalid implement_retry policy');
  return Math.min(max_multiplier, Math.max(2, Math.floor(multiplier)));
}

// PTY and spawnSync both use childEnv to transport per-call options across the process boundary.
export function implementChildOptions(retryMultiplier?: number) {
  return { ELANOUS_IMPLEMENT_TURN_OPTIONS: JSON.stringify({ toolTurnMultiplier: retryMultiplier }) };
}

export function implementTurnOptions(env: Readonly<Record<string, string | undefined>> = process.env) {
  const raw = env.ELANOUS_IMPLEMENT_TURN_OPTIONS;
  if (!raw) return {};
  const { toolTurnMultiplier } = JSON.parse(raw);
  if (toolTurnMultiplier === undefined) return {};
  return { toolTurnMultiplier: retryFactor({ ...retryPolicy(), multiplier: toolTurnMultiplier }) };
}

type Implement = SelfImplementSeams['implement'];
export const budgetMarker = 'IMPLEMENT_TOOL_BUDGET_EXHAUSTED';
export const exhaustedBudget = (text: string) => text.includes(budgetMarker) || /tool-loop budget exhausted/i.test(text);

export function implementAbortClass(detail: string) {
  if (detail.includes('tool-budget-no-change') || detail.includes(budgetMarker)) return 'tool-budget-no-change';
  if (/unmerged (?:files|paths)|fix conflicts and then commit/i.test(detail)) return 'commit-unmerged';
  if (/fake[-_ ]llm|llm[_ ]mode[=: ]+fake/i.test(detail)) return 'fake-llm';
  if (/wall[- ]?clock|timed?[- ]?out|timeout|deadline exceeded/i.test(detail)) return 'wallclock';
  if (/brain[- ]call[- ]failed|provider error|llm (?:call )?failed|auth_rejected|no (?:llm )?provider available/i.test(detail)) return 'brain-call-failed';
  if (exhaustedBudget(detail)) return 'tool-budget-no-change';
  return 'other';
}

/** The original implement deadline and cancellation cover both attempts. */
export async function implementWithBudgetRetry(implement: Implement, input: Parameters<Implement>[0],
  multiplier: () => number = retryFactor): ReturnType<Implement> {
  const first = await implement(input);
  const status = first.terminalStatus;
  if (first.ok || !status || status.changed || status.timedOut || input.signal?.aborted
    || implementAbortClass(first.summary) !== 'tool-budget-no-change') return first;
  const factor = multiplier();
  if (factor <= 1) return first;
  input.onSurfaceProgress?.(`Tool budget exhausted without changes. Retrying once with ${factor}× the turn budget.`);
  const next = await implement({ ...input, retryMultiplier: factor });
  if (next.ok || next.terminalStatus?.changed || next.terminalStatus?.timedOut || input.signal?.aborted) return next;
  const reason = implementAbortClass(next.summary);
  if (reason !== 'tool-budget-no-change') return next;
  return { ...next, completionDisposition: undefined, summary: `tool-budget-no-change: retry left no changes. ${next.summary}` };
}
