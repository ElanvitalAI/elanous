// CHAT-FAILED-ANSWER-SAYS-WHY — a chat turn that fails crosses the wire as «Internal error», so the person read «Answer failed» and
// nothing else (12-24: a class code whose relay refused the chat's path). The turn's failure now carries one short kind. The page
// has the words for each kind and never shows `details`, which stays for the terminal app (selectDashboardChatErrorDetail).
import { RequestError } from '@agentclientprotocol/sdk';
import { redactSecretText } from '../debug/log.js';
import { classifyError } from '../session-runtime/retry-policy.js';

export const TURN_FAILURE_KINDS = ['not-open', 'code-not-allowed', 'code-spent', 'code-ended', 'not-allowed', 'spent', 'sign-in', 'busy', 'offline', 'too-long', 'blocked', 'unknown'] as const;
export type TurnFailureKind = typeof TURN_FAILURE_KINDS[number];

/** The relay behind a code (a class, a shared grant) names its refusals (kit/compute-grant/llm-relay.ts). Only these speak of a code. */
const RELAY: Readonly<Record<string, TurnFailureKind>> = {
  'not-yet-open': 'not-open',
  'path-not-allowed': 'code-not-allowed', 'model-not-allowed': 'code-not-allowed', 'not-relayed': 'code-not-allowed',
  'budget-exhausted': 'code-spent', 'seat-cap-reached': 'code-spent',
  'unknown-seat': 'code-ended', 'seat-revoked': 'code-ended', 'grant-revoked': 'code-ended', 'grant-expired': 'code-ended',
  'grant-paused': 'busy', busy: 'busy',
};

export function turnFailureKind(err: unknown): TurnFailureKind {
  const text = err instanceof Error ? err.message : String(err);
  const relay = /"code"\s*:\s*"([a-z-]+)"/.exec(text)?.[1];
  if (relay && Object.hasOwn(RELAY, relay)) return RELAY[relay]!;
  const status = Number((err as { status?: unknown } | null)?.status) || Number(/\b(?:API|HTTP) (\d{3})\b/.exec(text)?.[1]);
  if (status === 401 || (err as { name?: unknown } | null)?.name === 'CoreTurnAuthRejectedError') return 'sign-in';
  if (status === 403 || status === 404) return 'not-allowed';
  switch (classifyError(err)) {
    case 'context-window-exceeded': return 'too-long';
    case 'quota-exceeded': return 'spent';
    case 'rate-limit': case 'overloaded': return 'busy';
    case 'network-transient': return 'offline';
    case 'safety-blocked': return 'blocked';
    case 'provider-unavailable': return 'sign-in';
    default: return status === 402 ? 'spent' : status === 429 || status >= 500 ? 'busy' : 'unknown';
  }
}

/** What the ACP server answers for a failed turn: the «Internal error» ⊕ `details` the SDK made of it before, with the kind beside. */
export function turnFailureError(err: unknown): RequestError {
  if (err instanceof RequestError) return err;
  const details = redactSecretText(err instanceof Error ? err.message : String(err));
  return new RequestError(-32603, 'Internal error', { details, failure: turnFailureKind(err) });
}
