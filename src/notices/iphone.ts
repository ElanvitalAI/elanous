// IPHONE-NOTICES — a notice for Elanous on an iPhone: locked here with the public half of the phone's own key, handed to the one sender by
// the phone's number, opened by the phone (apps/ios/ElanousiOS/NoticeOpener). The lock is the one of web push (RFC 8291, aes128gcm).
import { createHash } from 'node:crypto';
import * as webpushModule from 'web-push';
import { deleteSecretAsync, getSecretAsync, setSecretAsync } from '../nexus/config/secrets/index.js';
import type { PushSubscriptionRecord } from '../web-push/subscriptions.js';
import { sendHere, sendsHere, type ApplePhone } from './apple-here.js';
import { googleHere, sendGoogleHere } from './google-here.js';
import { noticePushPolicy } from './notice-push-policy.js';

const webpush = (webpushModule as unknown as { default?: typeof webpushModule }).default ?? webpushModule;
// The number of a phone is a secret: who has it can send to this phone. It lies with the other secrets of this computer; the list of
// subscriptions, the log and the screen know the phone by a mark made from it.
const NUMBER = /^iphone:([A-Za-z0-9_-]{43})$/, APPLE = /^apple(-sandbox)?:([0-9a-f]{64,200})$/, GOOGLE = /^google:([A-Za-z0-9_:-]{60,400})$/, MARK = /^iphone:([0-9a-f]{32})$/;
export const iphoneMark = (endpoint: string): string | null => MARK.exec(endpoint)?.[1] ?? null;
const secretId = (mark: string): string => `notices.iphone.${mark}`;
type Subscription = PushSubscriptionRecord['subscription'];

/** `google`: an Android phone of a headquarters. It is kept under the same mark as an iPhone, so every list, log and quiet hour treats both alike. */
interface Kept { number?: string; apple?: ApplePhone; google?: { readonly token: string; readonly device: string }; auth: string }
/** A phone brings its number, or, at a headquarters that sends itself, what Apple calls it (`device`: what the gate saw). Null = this is no phone with our app. */
export async function keepIphone(subscription: Subscription, device?: string): Promise<Subscription | null> {
  const number = NUMBER.exec(subscription.endpoint)?.[1], apple = APPLE.exec(subscription.endpoint), google = GOOGLE.exec(subscription.endpoint)?.[1];
  if (!number && !apple && !google) return null;
  if (apple && !await sendsHere(device) || google && !googleHere(device)) throw new Error('this computer does not send to this phone');
  const mark = createHash('sha256').update(number ?? google ?? apple![2]!).digest('hex').slice(0, 32);
  const kept: Kept = { ...(number ? { number } : google ? { google: { token: google, device: device! } } : { apple: { token: apple![2]!, sandbox: !!apple![1], device: device! } }), auth: subscription.keys.auth };
  await setSecretAsync(secretId(mark), JSON.stringify(kept));
  return { endpoint: `iphone:${mark}`, keys: { p256dh: subscription.keys.p256dh, auth: '' } };
}

/** Ends the number at the sender and here. A sender that cannot be reached keeps a number nobody has any more. */
export async function forgetIphone(mark: string): Promise<void> {
  const kept = await numberOf(mark);
  await deleteSecretAsync(secretId(mark));
  if (kept?.number) await ask('forget', { device: kept.number }).catch(() => undefined);
}
async function numberOf(mark: string): Promise<Kept | null> {
  const text = await getSecretAsync(secretId(mark));
  return text ? JSON.parse(text) as Kept : null;
}

/** The device a headquarters knows this phone by; null for a phone of a member. */
export async function phoneBehind(mark: string): Promise<string | null> { const kept = await numberOf(mark); return kept?.apple?.device ?? kept?.google?.device ?? null; }

/** One line of letters. Its length grows in steps, so it does not say how much is written. */
export function lockNotice(keys: { readonly p256dh: string; readonly auth: string }, said: Readonly<Record<string, unknown>>): string {
  const text = JSON.stringify(said), step = noticePushPolicy.computer.pad_bytes, bytes = Buffer.byteLength(text);
  const { cipherText } = webpush.encrypt(keys.p256dh, keys.auth, text + ' '.repeat(Math.ceil(bytes / step) * step - bytes), 'aes128gcm');
  return cipherText.toString('base64url');
}

export interface SenderDoor { readonly base: string; readonly fetch: typeof fetch }
let trial: SenderDoor | undefined;
export function _setSenderDoorForTest(door: SenderDoor | undefined): void { trial = door; }

async function ask(what: 'send' | 'forget', body: Record<string, string>): Promise<Response> {
  const door = trial ?? { base: (await import('../cli/secret-backup-cli.js')).memberBaseUrl({}, process.env), fetch };
  return door.fetch(new URL(`/v1/members/notice-push/${what}`, door.base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error',
    signal: AbortSignal.timeout(noticePushPolicy.computer.wait_ms) });
}

/** One thing has one name at Apple, so what is sent again takes its own place. Made with the phone's secret: it says nothing about the thing. */
const sameName = (tag: string, secret: string): string => createHash('sha256').update(`${secret}\n${tag}`).digest('base64url');

/** `remove`: this phone took Elanous off, or belongs to somebody else now. */
export async function sendToIphone(mark: string, p256dh: string, said: Readonly<Record<string, unknown>>, kind?: string, only?: string): Promise<{ ok: boolean; remove: boolean; reason?: string; quiet?: true }> {
  try {
    const kept = await numberOf(mark);
    if (!kept) return { ok: false, remove: true, reason: 'no-number' };
    if (only && (kept.apple ?? kept.google)?.device !== only) return { ok: true, remove: false, quiet: true }; // it is for another phone
    const block = lockNotice({ p256dh, auth: kept.auth }, said);
    if (kept.apple || kept.google) {
      const same = typeof said.tag === 'string' ? sameName(said.tag, kept.auth) : undefined;
      const got = kept.google ? await sendGoogleHere(kept.google, block, kind, same) : await sendHere(kept.apple!, block, kind, same);
      if (got === 'gone') await deleteSecretAsync(secretId(mark));
      if (got === 'quiet') return { ok: true, remove: false, quiet: true };
      return got === 'taken' ? { ok: true, remove: false } : { ok: false, remove: got === 'gone', reason: `${kept.google ? 'google' : 'apple'}-${got}` };
    }
    if (!kept.number) return { ok: false, remove: true, reason: 'no-number' };
    const answer = await ask('send', { device: kept.number, block });
    if (answer.ok) return { ok: true, remove: false };
    const { error } = await answer.json().catch(() => ({})) as { error?: unknown }, gone = error === 'phone-gone';
    if (gone) await deleteSecretAsync(secretId(mark));
    return { ok: false, remove: gone, reason: `${answer.status} ${typeof error === 'string' ? error : ''}`.trim() };
  } catch (error) { return { ok: false, remove: false, reason: error instanceof Error ? [error.name, (error as { code?: unknown }).code].filter(Boolean).join(' ') : 'unknown' }; }
}
