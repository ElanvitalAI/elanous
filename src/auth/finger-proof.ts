// PHONE-YES-IS-SIGNED — a yes to what cannot be undone, signed inside a phone. Elanous on the phone makes a key in its secure chip that only its owner's finger
// opens; this computer keeps the public half beside the phone (phone-keys.ts). Each yes gets a number that works once, for a short time, for this phone and this
// very question. The app shows `text` as it stands here and signs it, so whoever changes the words on the way gets a signature that fits no question.
import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import limits from '../../graphs/policies/phone-keys.yaml';
import { debug } from '../debug/log.js';
import { phoneFinger, setPhoneFinger } from './phone-keys.js';

/** What a yes is for. `text` is everything the person must read: the tool and its whole command, or the question. */
export interface FingerQuestion { readonly kind: 'chat' | 'decision' | 'graph' | 'room' | 'mission' | 'workflow'; readonly id: string; readonly answer: string; readonly text: string }
/** `help`: the plain sentence for a phone that cannot sign (an older app, one that was installed again). It is not signed. */
export interface FingerAsk extends FingerQuestion { readonly number: string; readonly until: string; readonly help: string }
export const FINGER_KEY_HELP = '이 휴대폰의 지문 확인이 필요해요. 지문 창이 안 뜨면 앱을 새 판으로 바꾸거나, 컴퓨터의 엘라누스에서 설정 → 휴대폰을 열고 QR을 다시 찍어 주세요. 컴퓨터에서 답해도 돼요.';

/** The bytes the phone signs, in UTF-8. */
export const yesWords = (number: string, q: FingerQuestion): string => ['elanous-yes-1', number, q.kind, q.id, q.answer, q.text].join('\n');
/** What it signs when it hands over its key: that it holds the other half. */
export const keyWords = (key: string): string => `elanous-finger-key-1\n${key}`;

/** The 65 bytes of a P-256 point (0x04 ‖ x ‖ y) in base64, as the secure chip of an iPhone gives them. */
function publicKeyOf(key: string): KeyObject | null {
  const point = Buffer.from(key, 'base64');
  if (point.length !== 65 || point[0] !== 4) return null;
  try { return createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } }); } catch { return null; }
}
function signed(key: string, words: string, signature: unknown): boolean {
  const half = publicKeyOf(key);
  if (!half || typeof signature !== 'string' || !signature) return false;
  try { return verify('sha256', Buffer.from(words, 'utf8'), half, Buffer.from(signature, 'base64')); } catch { return false; }
}

export interface FingerKey { readonly key: string; readonly signature: string }
/** A key as a phone hands it over, or null when it is none or the phone does not hold its other half. */
export function goodFingerKey(value: unknown): string | null {
  const given = (value ?? {}) as { key?: unknown; signature?: unknown };
  return typeof given.key === 'string' && signed(given.key, keyWords(given.key), given.signature) ? given.key : null;
}

const waiting = new Map<string, { phone: string; about: string; until: number }>();
const about = (q: FingerQuestion): string => createHash('sha256').update(yesWords('', q)).digest('hex');

export function askFinger(phone: string, q: FingerQuestion, now = Date.now()): FingerAsk {
  for (const [number, row] of waiting) if (row.until <= now) waiting.delete(number);
  const mine = [...waiting].filter(([, row]) => row.phone === phone);
  for (const [number] of mine.slice(0, Math.max(0, mine.length - limits.finger_open_questions + 1))) waiting.delete(number);
  const number = randomBytes(32).toString('base64url'), until = now + limits.finger_ms;
  waiting.set(number, { phone, about: about(q), until });
  return { kind: q.kind, id: q.id, answer: q.answer, text: q.text, number, until: new Date(until).toISOString(), help: FINGER_KEY_HELP };
}

/** Is this the signed yes of this phone to this question? The number is over after the first try, right or wrong. The log says only how it ended. */
export function takeFinger(phone: string, q: FingerQuestion, proof: unknown, where: { dir?: string; now?: number } = {}): boolean {
  const given = (proof ?? {}) as { number?: unknown; signature?: unknown };
  if (typeof given.number !== 'string') return false;
  const row = waiting.get(given.number), key = phoneFinger(phone, where);
  waiting.delete(given.number);
  const why = !row ? 'number-unknown' : row.until <= (where.now ?? Date.now()) ? 'number-late' : row.phone !== phone ? 'other-phone' : row.about !== about(q) ? 'other-question'
    : !key ? 'no-key' : signed(key, yesWords(given.number, q), given.signature) ? null : 'signature';
  debug.log('auth.finger', why ? 'refused' : 'taken', { phone, kind: q.kind, ...(why ? { why } : {}) });
  return !why;
}

/** A phone that joined before it had such a key hands one over: once, and only where its gate knows the device. Otherwise the phone joins again by the QR. */
export function addFingerKey(phone: string, value: unknown, where: { dir?: string; device?: string; now?: number } = {}): 'added' | 'bad-key' | 'join-again' {
  const key = goodFingerKey(value);
  if (!key) return 'bad-key';
  const added = where.device !== undefined && setPhoneFinger(phone, key, { ...where, device: where.device });
  debug.log('auth.finger', added ? 'key-added' : 'key-refused', { phone });
  return added ? 'added' : 'join-again';
}
