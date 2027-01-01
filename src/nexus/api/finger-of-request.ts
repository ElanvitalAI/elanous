// PHONE-YES-IS-SIGNED for the doors that take an answer over HTTP. A phone is known by its key, not by what its program calls itself.
import { askFinger, FINGER_KEY_HELP, takeFinger, type FingerAsk, type FingerQuestion } from '../../auth/finger-proof.js';
import { matchPhoneKey } from '../../auth/phone-keys.js';
import { FINGER_NEEDED, FINGER_NEEDED_BOTH_WAYS, fingerNeeded, withoutFinger } from '../../graph-runner/needs-finger.js';
import { requestDevice } from './request-device.js';

const bearer = (req: Request): string | undefined => req.headers.get('authorization')?.replace(/^Bearer /u, '').trim();
/** The key this answer came with, when it is the key of a phone that is connected now. */
export const phoneKeyOf = (req: Request): string | undefined => { const key = bearer(req); return matchPhoneKey(key, { device: requestDevice(req) }) ? key : undefined; };

/** What is missing before this answer may count. `ask`: what the phone has to sign; without it the phone has no key of its owner's finger. */
export interface FingerGap { readonly ask?: FingerAsk }

/** null = the answer counts. `signed` = by the finger, so nobody has to be asked a second time. Ask only about what cannot be undone: a number is used up here. */
export function fingerGap(req: Request, body: unknown, q: FingerQuestion): { gap: FingerGap } | { gap: null; signed: boolean } {
  const phone = matchPhoneKey(bearer(req), { device: requestDevice(req) });
  const said = (body ?? {}) as { finger?: unknown; owner?: unknown };
  if (phone?.finger) return takeFinger(phone.id, q, said.finger) ? { gap: null, signed: true } : { gap: { ask: askFinger(phone.id, q) } };
  return withoutFinger(req, body) || (phone && said.owner !== 'checked') ? { gap: {} } : { gap: null, signed: false };
}

/** The words of the refusal, for doors that build their own answer. */
export const gapWords = (gap: FingerGap, bothWays = false): { error: string; message: string; ask?: FingerAsk } =>
  ({ ...(bothWays ? FINGER_NEEDED_BOTH_WAYS : FINGER_NEEDED), ...(gap.ask ? { message: FINGER_KEY_HELP, ask: gap.ask } : {}) });
/** The refusal itself. An app of before this shows `error` as it stands, so that is the plain sentence with the way out; a newer one reads `ask`. */
export const gapAnswer = (req: Request, gap: FingerGap, bothWays = false): Response => gap.ask
  ? Response.json({ error: FINGER_KEY_HELP, code: FINGER_NEEDED.error, ask: gap.ask }, { status: 422, headers: { 'cache-control': 'no-store' } })
  : fingerNeeded(req, bothWays);
