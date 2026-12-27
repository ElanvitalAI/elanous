// ACP-NATIVE-LLM — one error type for every way an ACP-backed LLM call fails, so
// the router above treats it like any API provider failure: `status` carries the
// HTTP-like number the existing retry/fallback code already reads (401 auth ·
// 429 quota · 503 unavailable · 504 timeout · 502 bad answer), `kind` is the
// precise class, `raw` keeps the backend's own words (redacted, bounded).
import { redactSecretText } from '../../debug/log.js';
import { AcpProtocolViolationError, classifyHandFailure } from '../../acp/acp-hand-event-adapter.js';
import type { AcpLlmBackendProfile } from './backends.js';

export type AcpLlmErrorKind =
  | 'auth_required'
  | 'quota'
  | 'handshake_hang'
  | 'timeout'
  | 'protocol'
  | 'crash'
  | 'schema_invalid'
  | 'aborted'
  | 'not_installed'
  /** The session opened without reading our tool list, twice: the call was not started. */
  | 'tools_unattached';

const STATUS: Record<AcpLlmErrorKind, number> = {
  auth_required: 401,
  quota: 429,
  handshake_hang: 503,
  timeout: 504,
  protocol: 502,
  crash: 503,
  schema_invalid: 502,
  aborted: 499,
  not_installed: 503,
  tools_unattached: 503,
};

/** Kinds after which the router should move to another route instead of retrying this one. */
const ROUTE_AWAY: ReadonlySet<AcpLlmErrorKind> = new Set(['auth_required', 'quota', 'handshake_hang', 'not_installed']);

export function redactAcpReasonText(text: string): string {
  const secretSafe = redactSecretText(String(text ?? ''))
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '***')
    .replace(/\b(account|acct|user|username|payer|login)(\s*[:=]\s*|\s+)["']?[^\s"',;)]{2,}/gi, '$1$2***')
    .trim();
  return secretSafe || 'unknown';
}

export class AcpLlmError extends Error {
  readonly kind: AcpLlmErrorKind;
  readonly status: number;
  readonly backend: string;
  /** The backend's own error text (redacted · ≤ 600 chars). */
  readonly raw: string;
  readonly resetAt?: string;
  /** True when the next route should be tried now (this one will not answer soon). */
  readonly routeAway: boolean;
  constructor(init: { kind: AcpLlmErrorKind; backend: string; message: string; raw?: string; resetAt?: string; cause?: unknown }) {
    super(init.message, init.cause !== undefined ? { cause: init.cause } : undefined);
    this.name = 'AcpLlmError';
    this.kind = init.kind;
    this.status = STATUS[init.kind];
    this.backend = init.backend;
    this.raw = redactSecretText(init.raw ?? '').slice(0, 600);
    if (init.resetAt) this.resetAt = init.resetAt;
    this.routeAway = ROUTE_AWAY.has(init.kind);
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    const e = error as { message?: unknown; data?: unknown };
    const data = e.data && typeof e.data === 'object' ? JSON.stringify(e.data) : '';
    return [typeof e.message === 'string' ? e.message : '', data].filter(Boolean).join(' ') || JSON.stringify(error);
  }
  return String(error);
}

/** Sign-in failures the shared hand classifier does not know by wording (captured 12-03: gcp1 claude 401 «OAuth access token has been revoked»). */
const AUTH_WORDING = /oauth (access )?token has (been )?(revoked|expired)|not (signed|logged) in|sign in required|\/login\b/i;

function seconds(ms: number): string {
  const n = Math.max(1, Math.round(ms / 1000));
  return `${n} second${n === 1 ? '' : 's'}`;
}

/** User-facing sentence per kind (English · no internal jargon). */
export function acpLlmErrorMessage(profile: Pick<AcpLlmBackendProfile, 'product' | 'loginHint'>, kind: AcpLlmErrorKind, extra: { resetAt?: string; ms?: number } = {}): string {
  const p = profile.product;
  switch (kind) {
    case 'auth_required': return `${p} is not signed in on this machine. To use it, ${profile.loginHint}, then try again.`;
    // ACP-FALLBACK-TOOLLESS: the error states the fact only. Whether another brain takes the turn is the router's call
    // (uses.yaml subscription_fallback.order); when it does, the screen names that brain (`⚠ 공급자 전환: a → b`).
    case 'quota': return `${p} has reached its subscription limit${extra.resetAt ? ` until ${extra.resetAt}` : ' for now'}.`;
    case 'handshake_hang': return `${p} did not start within ${seconds(extra.ms ?? 5000)}. If this keeps happening, restart ${p} or reinstall it.`;
    case 'timeout': return `${p} did not finish the answer within ${seconds(extra.ms ?? 0)}.`;
    case 'protocol': return `${p} sent a reply Elanous could not read. Updating ${p} usually fixes this.`;
    case 'crash': return `${p} stopped unexpectedly while answering.`;
    case 'schema_invalid': return `${p} did not answer in the required format, even after being asked again.`;
    case 'aborted': return 'The request was cancelled.';
    case 'not_installed': return `${p} is not installed on this machine.`;
    case 'tools_unattached': return `The tools did not attach to ${p}, so the work was not started.`;
  }
}

/** Classify a thrown ACP failure. `phase` decides hang vs timeout: a wait that expires before the session exists is a handshake hang. */
export function classifyAcpLlmError(
  profile: AcpLlmBackendProfile,
  error: unknown,
  phase: 'handshake' | 'prompt',
  opts: { now?: () => Date; timeoutMs?: number } = {},
): AcpLlmError {
  if (error instanceof AcpLlmError) return error;
  const raw = errorText(error);
  const make = (kind: AcpLlmErrorKind, resetAt?: string): AcpLlmError => new AcpLlmError({
    kind, backend: profile.id, raw, cause: error, ...(resetAt ? { resetAt } : {}),
    message: acpLlmErrorMessage(profile, kind, { ...(resetAt ? { resetAt } : {}), ...(opts.timeoutMs ? { ms: opts.timeoutMs } : {}) }),
  });
  if ((error as { name?: unknown })?.name === 'AcpAuthRequiredError' || AUTH_WORDING.test(raw)) return make('auth_required');
  if (error instanceof AcpProtocolViolationError) return make('protocol');
  if (/not found on PATH|ENOENT|binary not found|not executable/i.test(raw)) return make('not_installed');
  const hand = classifyHandFailure(error, opts.now);
  switch (hand.class) {
    case 'auth': return make('auth_required');
    case 'usage_limit': return make('quota', hand.resetAt);
    case 'timeout': return make(phase === 'handshake' ? 'handshake_hang' : 'timeout');
    case 'protocol': return make('protocol');
    default: return make('crash');
  }
}
