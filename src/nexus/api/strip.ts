import { matchPhoneKey } from '../../auth/phone-keys.js';
import { checkAuth, type MetaAuthOpts } from './meta-auth.js';
import { requestDevice } from './request-device.js';
import { jsonResponse } from './json-response.js';

export interface StripRegistrationInput {
  phoneId: string;
  missionId: string;
  token: string;
}

export type StripRegistrationResult =
  | { accepted: true; phoneId: string; missionId: string }
  | { accepted: false; error: 'phone-not-authorized' | 'invalid-registration' };

const registrations = new Map<string, StripRegistrationInput>();

/** Register one Live Activity push token for the phone that authenticated the request. */
export function registerStrip(
  input: StripRegistrationInput,
  authenticatedPhoneId: string | undefined,
): StripRegistrationResult {
  if (!authenticatedPhoneId || input.phoneId !== authenticatedPhoneId) {
    return { accepted: false, error: 'phone-not-authorized' };
  }
  if (!input.missionId || !input.token) {
    return { accepted: false, error: 'invalid-registration' };
  }
  registrations.set(`${input.phoneId}:${input.missionId}`, input);
  return { accepted: true, phoneId: input.phoneId, missionId: input.missionId };
}

function isRegistrationInput(value: unknown): value is StripRegistrationInput {
  if (!value || typeof value !== 'object') return false;
  const input = value as Record<string, unknown>;
  return typeof input.phoneId === 'string'
    && typeof input.missionId === 'string'
    && typeof input.token === 'string';
}

function authenticatedPhoneId(req: Request): string | undefined {
  const authorization = req.headers.get('authorization') ?? '';
  if (!authorization.startsWith('Bearer ')) return undefined;
  const token = authorization.slice('Bearer '.length).trim();
  const phone = matchPhoneKey(token, { device: requestDevice(req) });
  return phone?.id;
}

export async function handleStripRegistration(req: Request, opts: MetaAuthOpts): Promise<Response> {
  if (req.method !== 'POST' || !checkAuth(req, opts)) {
    return jsonResponse({ error: 'unauthorized' }, 401);
  }
  const phoneId = authenticatedPhoneId(req);
  if (!phoneId) return jsonResponse({ error: 'phone-auth-required' }, 403);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'invalid-registration' }, 400);
  }
  if (!isRegistrationInput(body)) return jsonResponse({ error: 'invalid-registration' }, 400);
  const result = registerStrip(body, phoneId);
  return result.accepted
    ? jsonResponse(result, 201)
    : jsonResponse({ error: result.error }, result.error === 'phone-not-authorized' ? 403 : 400);
}
