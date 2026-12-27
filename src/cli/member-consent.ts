/** The new privacy policy: is this member still to be asked, and «I agree» once the person said so. */
const ORIGIN = 'https://api.elanous.ai';
export const PRIVACY_URL = 'https://elanous.ai/privacy';

export type MemberConsentCode = 'NO_SESSION' | 'POLICY_CHANGED' | 'OFFLINE' | 'FAILED';
export class MemberConsentError extends Error { constructor(readonly code: MemberConsentCode) { super(code); } }
/** The server turned nothing on: this member has not agreed to the policy of this date yet. */
export class PolicyConsentRequiredError extends Error {
  constructor(readonly privacy: string) { super('POLICY_CONSENT_REQUIRED'); }
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateOf = (value: unknown): string | null => typeof value === 'string' && DATE.test(value) ? value : null;

/** Reads a 428 answer of a door that turns something on. Any other answer is left alone. */
export async function consentAskedBy(response: Response): Promise<string | null> {
  if (response.status !== 428) return null;
  const body = await response.json().catch(() => null) as { error?: unknown; policies?: { privacy?: unknown } } | null;
  return body?.error === 'policy-consent-required' ? dateOf(body.policies?.privacy) : null;
}

async function ask(input: { session: string; fetchImpl?: typeof fetch }, init: RequestInit): Promise<Record<string, unknown>> {
  if (!/^(?:eds|aps)_[A-Za-z0-9_-]+$/.test(input.session)) throw new MemberConsentError('NO_SESSION');
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(ORIGIN + '/v1/members/consents', { ...init,
      headers: { authorization: 'Bearer ' + input.session, accept: 'application/json', 'content-type': 'application/json' },
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  } catch { throw new MemberConsentError('OFFLINE'); }
  if (response.ok) return await response.json().catch(() => ({})) as Record<string, unknown>;
  await response.body?.cancel();
  throw new MemberConsentError(response.status === 401 ? 'NO_SESSION' : response.status === 409 ? 'POLICY_CHANGED' : response.status >= 500 ? 'OFFLINE' : 'FAILED');
}

/** The date to show the person, or null when there is nothing to ask. */
export async function memberConsentWanted(input: { session: string; fetchImpl?: typeof fetch }): Promise<string | null> {
  const { privacy } = await ask(input, { method: 'GET' });
  if (privacy !== null && !dateOf(privacy)) throw new MemberConsentError('FAILED');
  return privacy as string | null;
}
export async function agreeToPrivacy(input: { session: string; privacy: string; fetchImpl?: typeof fetch }): Promise<void> {
  await ask(input, { method: 'POST', body: JSON.stringify({ privacy: input.privacy }) });
}
