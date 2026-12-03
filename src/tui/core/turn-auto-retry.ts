import { classifyTurnFailure } from '../chat/error-card.js';

/**
 * HAND-LLM-ERROR-AUTO-RESUME — the TUI's own backoff retry for a TRANSIENT provider failure.
 * A persistent failure is NOT retried here: after the cap the existing failure card stands and
 * the run-doctor graph (graphs/triggers/hand-tab-health.yaml) takes over — detection, resume input,
 * provider-switch proposal — without a person's Enter.
 */

/** Only these classified causes are transient enough to auto-retry. */
export const TURN_AUTO_RETRY_CAUSES: readonly string[] = [
  'Rate limit exceeded or provider overloaded',
  'Provider server error',
  'No response; timed out',
  'Response stream was cut',
  'Network connection failed',
];

/** Exponential-ish backoff: 2s → 8s → 30s (3 attempts max, matching the run-doctor cadence). */
export const TURN_AUTO_RETRY_DELAYS_MS: readonly number[] = [2_000, 8_000, 30_000];

export const TURN_AUTO_RETRY_MAX_ATTEMPTS = TURN_AUTO_RETRY_DELAYS_MS.length;

export interface TurnAutoRetryDecision {
  /** true → the TUI resubmits the same turn text after delayMs (no person Enter). */
  retry: boolean;
  /** The attempt this retry will be (1-based) — 0 when retry is false. */
  attempt: number;
  /** Backoff before the resubmit; 0 when retry is false. */
  delayMs: number;
  /** classifyTurnFailure's secret-free cause label (also null for an unclassified error → no retry). */
  cause: string | null;
}

/**
 * Decide whether a failed turn gets one more automatic retry.
 * Never retries: an auth failure (authFailureKind or the classified auth cause), a rejected tool
 * schema (our own defect, deterministic), a missing config, or an unclassified error — those keep
 * the one-shot failure card so run-doctor can take over on its own cadence.
 */
export function decideTurnAutoRetry(input: {
  error?: string;
  authFailureKind?: string | null;
  /** Attempts already spent on this same turn text (0 for the first failure). */
  attempt?: number;
  maxAttempts?: number;
  delaysMs?: readonly number[];
}): TurnAutoRetryDecision {
  const max = input.maxAttempts ?? TURN_AUTO_RETRY_MAX_ATTEMPTS;
  const delays = input.delaysMs ?? TURN_AUTO_RETRY_DELAYS_MS;
  const attempt = input.attempt ?? 0;
  const cause = classifyTurnFailure(input.error);
  const transient = cause !== null && TURN_AUTO_RETRY_CAUSES.includes(cause)
    && cause !== 'Authentication was denied'
    && cause !== 'A tool schema was rejected by the provider'
    && cause !== 'No config yet — run `elanous` once interactively before using the Next TUI REPL.';
  if (!transient || input.authFailureKind || attempt >= max) return { retry: false, attempt: 0, delayMs: 0, cause };
  return { retry: true, attempt: attempt + 1, delayMs: delays[Math.min(attempt, delays.length - 1)]!, cause };
}
