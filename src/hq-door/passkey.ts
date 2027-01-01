// HQ-DOOR-PASSKEY — reads what a browser hands over when a finger opened a passkey (WebAuthn, P-256 only). The passkey belongs to one address: the browser
// signs for that address and no other, so a page elsewhere, also one beside it under the same domain, gets nothing that counts here.
import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';

/** What a device leaves here: no secret. */
export interface Passkey { readonly id: string; readonly x: string; readonly y: string; /** The person's other devices with the same account have it too. */ readonly shared: boolean }
export type PasskeyRefusal = 'malformed' | 'other-question' | 'other-address' | 'no-finger' | 'other-key' | 'signature';
type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: PasskeyRefusal };
const no = (why: PasskeyRefusal): { ok: false; why: PasskeyRefusal } => ({ ok: false, why });

const bytes = (value: unknown): Buffer | null => (typeof value === 'string' && value.length < 8192 && /^[A-Za-z0-9_-]+$/u.test(value) ? Buffer.from(value, 'base64url') : null); // not-policy: far above what a browser sends
const sha = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest();
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);
// Bits of the flag byte (WebAuthn, «authenticator data»).
const PRESENT = 0x01, VERIFIED = 0x04, SHAREABLE = 0x08, HAS_KEY = 0x40;
const HEAD = 37, KEY_ID_AT = 55; // not-policy: fixed places of the format
// A P-256 key as every browser writes it (COSE, shortest form): kty 2, alg -7, crv 1, x, y.
const KEY_FRONT = Buffer.from('a5010203262001215820', 'hex'), KEY_MIDDLE = Buffer.from('225820', 'hex');

function common(client: Buffer, data: Buffer, want: { host: string; question: string; type: string }): PasskeyRefusal | null {
  let said: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try { said = JSON.parse(client.toString('utf8')) as typeof said; } catch { return 'malformed'; }
  if (!said || typeof said !== 'object' || said.type !== want.type || data.length < HEAD) return 'malformed';
  if (said.challenge !== want.question) return 'other-question';
  if (said.origin !== `https://${want.host}` || said.crossOrigin === true || !same(data.subarray(0, 32), sha(want.host))) return 'other-address';
  return (data[32]! & (PRESENT | VERIFIED)) === (PRESENT | VERIFIED) ? null : 'no-finger';
}

/** A new passkey, made for this question at this address with the owner's finger. */
export function newPasskey(given: unknown, want: { host: string; question: string }): Read<Passkey> {
  const sent = (given ?? {}) as { client?: unknown; data?: unknown }, client = bytes(sent.client), data = bytes(sent.data);
  if (!client || !data) return no('malformed');
  const why = common(client, data, { ...want, type: 'webauthn.create' });
  if (why) return no(why);
  if (!(data[32]! & HAS_KEY) || data.length < KEY_ID_AT) return no('malformed');
  const length = data.readUInt16BE(KEY_ID_AT - 2), id = data.subarray(KEY_ID_AT, KEY_ID_AT + length), key = data.subarray(KEY_ID_AT + length);
  const front = KEY_FRONT.length, middle = front + 32, second = middle + KEY_MIDDLE.length, end = second + 32;
  if (!length || id.length !== length || key.length < end || !same(key.subarray(0, front), KEY_FRONT) || !same(key.subarray(middle, second), KEY_MIDDLE)) return no('malformed');
  const made = { id: id.toString('base64url'), x: key.subarray(front, middle).toString('base64url'), y: key.subarray(second, end).toString('base64url'), shared: !!(data[32]! & SHAREABLE) };
  try { createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: made.x, y: made.y } }); } catch { return no('malformed'); }
  return { ok: true, value: made };
}

/** Which of these passkeys signed exactly this question at this address, with the owner's finger just now? */
export function signedBy(given: unknown, keys: readonly Passkey[], want: { host: string; question: string }): Read<Passkey> {
  const sent = (given ?? {}) as { id?: unknown; client?: unknown; data?: unknown; signature?: unknown };
  const client = bytes(sent.client), data = bytes(sent.data), signature = bytes(sent.signature);
  if (!client || !data || !signature) return no('malformed');
  const why = common(client, data, { ...want, type: 'webauthn.get' });
  if (why) return no(why);
  const key = keys.find((one) => one.id === sent.id);
  if (!key) return no('other-key');
  try {
    const half = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: key.x, y: key.y } });
    return verify('sha256', Buffer.concat([data, sha(client)]), half, signature) ? { ok: true, value: key } : no('signature');
  } catch { return no('signature'); }
}
