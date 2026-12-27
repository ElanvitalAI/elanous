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

/** The refusal requireLiveCapsuleBrain throws; shared so the classifier reads the gate's own words, not a transcript mention. */
export const LIVE_CAPSULE_BRAIN_REFUSAL = 'production capsule refused: fake-llm or unavailable credential';

export function implementAbortClass(detail: string, source: 'terminal' | 'transcript' = 'terminal') {
  if (detail.includes('tool-budget-no-change') || detail.includes(budgetMarker)) return 'tool-budget-no-change';
  if (/unmerged (?:files|paths)|fix conflicts and then commit/i.test(detail)) return 'commit-unmerged';
  // requireLiveCapsuleBrain's typed refusal: the production gate itself refused a fake or credential-less brain.
  if (detail.includes(LIVE_CAPSULE_BRAIN_REFUSAL)) return 'fake-llm';
  if (source === 'terminal' && /wall[- ]?clock|timed?[- ]?out|timeout|deadline exceeded/i.test(detail)) return 'wallclock';
  if (/contract[- ]refused|(?:goal[- ]contract|contract).*?(?:refused|invalid|incomplete|missing)/i.test(detail)) return 'contract-refused';
  if (source === 'terminal' && /push[- ](?:fail(?:ed)?|refused)|non-fast-forward|failed to push/i.test(detail)) return 'push-fail';
  if (source === 'terminal' && /test[- ]fail(?:ed)?|focused tests? failed|\b[1-9]\d* fail\b|typecheck failed|tsc failed/i.test(detail)) return 'test-fail';
  // Provider events, not mentions of --fake-llm in goals/help/source, establish the brain.
  const events = detail.split(/\r?\n/).filter(line => /\bllm\.(?:provider|response|stream)\b/.test(line));
  const real = events.some(line => /["']?source["']?\s*[:=]\s*["']?real\b/i.test(line)
    || (/\bllm\.(?:response|stream)\b/.test(line) && /["']?provider["']?\s*[:=]\s*["']?[\w:-]+/.test(line)
      && !/(?:test-fake-llm|sim-llm:.*:(?:fake|replay))/.test(line)));
  const fake = events.some(line => /["']?source["']?\s*[:=]\s*["']?fake\b/i.test(line))
    || /^(?:fake-llm|(?:ELANOUS_)?LLM_MODE\s*[:=]\s*fake)$/im.test(detail.trim());
  if (fake && !real) return 'fake-llm';
  if (/자격 없음 ·|unknown provider: |brain[- ]call[- ]failed|provider error|llm (?:call )?failed|auth_rejected|no (?:llm )?provider available/i.test(detail)) return 'brain-call-failed';
  if (exhaustedBudget(detail)) return 'tool-budget-no-change';
  if (/no[- ]diff|nothing[- ]to[- ]commit/i.test(detail)) return 'no-diff';
  return 'other';
}

const RELAY_AWAY = /\bbrain relay (?:account-banned|draining|unreachable|relay-down|session-lost|stream-broken)\b/;
const RELAY_AWAY_TAIL = 4_000;   // not-policy: the last screenful, where the failure that ended the body is

/** Read the complete child transcript before its human summary is truncated. */
export function childAbortReason(detail: string, facts: { timedOut: boolean; changed: boolean; toolCalls?: number; reached?: boolean; bootReason?: string }) {
  if (facts.timedOut) return 'wallclock';
  // Transcript text includes commands, tool output and the goal itself. None of those
  // establish a deadline, a failed test, or a failed push. Only the driver's
  // timeout fact above establishes a wallclock at this boundary.
  const reason = implementAbortClass(detail, 'transcript');
  // GIVEN-BRAIN-NEVER-PAYS: HQ's relay stayed away and this body had no other brain. Said by the end of the transcript, with nothing changed:
  // the goal was not tried, so it is placed again and no attempt is counted.
  if (!facts.changed && RELAY_AWAY.test(detail.slice(-RELAY_AWAY_TAIL))) return 'brain-relay-away';
  if (reason !== 'other' && reason !== 'no-diff') return reason;
  if (facts.changed) return reason;
  // Not one tool call and no end of its own: the brain never answered, which is not «nothing to change».
  return facts.toolCalls === 0 && !facts.reached && !facts.bootReason ? 'brain-call-failed' : 'no-diff';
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
