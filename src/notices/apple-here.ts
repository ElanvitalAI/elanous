// IPHONE-NOTICES — a headquarters sends to its own phones itself, without the sender of the members: it has Apple's key in its vault. The
// key is read in place for a send and goes nowhere else. Only a phone that the headquarters lists (`operator.phones`), that came through its
// gate and still has its own key here (src/auth/phone-keys.ts) is told anything.
import { listPhones } from '../auth/phone-keys.js';
import { hqOperatorPolicy } from '../nexus/api/hq-operator-session.js';
import { loadTailnetAccessPolicy } from '../nexus/api/tailnet-auth.js';
import { noticePushPolicy } from './notice-push-policy.js';
import { appleSender, type AppleAnswer, type AppleSender } from './apple-sender.js';
import { getSecretAsync } from '../nexus/config/secrets/index.js';

const KEY = ['ELANOUS_APNS_KEY_P8_B64', 'ELANOUS_APNS_KEY_ID', 'ELANOUS_APNS_TEAM_ID'] as const;
export interface ApplePhone { readonly token: string; readonly sandbox: boolean; readonly device: string }

let trial: AppleSender | undefined;
export function _setAppleHereForTest(sender: AppleSender | undefined): void { trial = sender; }

/** The gate of this headquarters; null on every other computer. */
export function headquarters(): ReturnType<typeof hqOperatorPolicy> {
  const path = process.env.ELANOUS_NEXUS_TAILNET_POLICY;
  try { return path ? hqOperatorPolicy(loadTailnetAccessPolicy(path)) : null; } catch { return null; }
}
/** A headquarters that calls its owner's own phone. */
export const callsOwnPhones = (): boolean => !!headquarters()?.phone_notices;
/** A phone this headquarters lists, that came through its gate and still has its own key here. */
export const known = (device: string | undefined): device is string => {
  const here = headquarters();
  return !!device && !!here?.phone_notices && !!here.phones?.includes(device) && listPhones().some(phone => phone.device === device);
};
/** What happens inside a headquarters stays there: only the kinds named for it call a person, and before it is opened only the test. */
export const calls = (kind: string | undefined): boolean => kind === 'test' || (headquarters()?.phone_notices === 'on' && !!kind && noticePushPolicy.headquarters.kinds.includes(kind));

/** Would a notice of this kind go out from here at all? A computer that is no headquarters keeps nothing back. */
export const calledFromHere = (kind: string): boolean => !headquarters() || calls(kind);

let kept: { mark: string; send: AppleSender } | undefined;
async function sender(): Promise<AppleSender | null> {
  if (trial) return trial;
  const [pem, keyId, teamId] = await Promise.all(KEY.map(id => getSecretAsync(id)));
  if (!pem || !keyId || !teamId) return null;
  const mark = `${keyId}/${teamId}`; // one sender keeps Apple's pass for its time; a new key in the vault makes a new one
  if (kept?.mark !== mark) kept = { mark, send: appleSender({ keyId: keyId.trim(), teamId: teamId.trim(), keyPem: Buffer.from(pem, 'base64').toString('utf8') }) };
  return kept.send;
}

/** Can this computer send to the phone that asks? The phone then needs no member account for its notices. */
export async function sendsHere(device: string | undefined): Promise<boolean> { return known(device) && !!await sender(); }

/** Would this kind ring on that phone from here? */
export async function callsHere(device: string, kind: string): Promise<boolean> { return calls(kind) && await sendsHere(device); }

/** `quiet`: not a thing for this phone. Nothing was sent, and nobody tries again. */
export async function sendHere(phone: ApplePhone, block: string, kind: string | undefined, same?: string): Promise<AppleAnswer | 'quiet'> {
  if (!known(phone.device)) return headquarters()?.phone_notices ? 'gone' : 'quiet';
  if (!calls(kind)) return 'quiet';
  const send = await sender();
  return send ? send({ token: phone.token, sandbox: phone.sandbox }, block, same) : 'failed';
}
