// IPHONE-NOTICES — hands a locked notice to Apple for one phone. Used by the one sender of the members and by a headquarters for its own phones.
import { debug } from '../debug/log.js';
import { createApnsTransport, type ApnsTransportOpts } from '../notification-apns.js';
import { noticePushPolicy as policy } from './notice-push-policy.js';

/** What Apple answered: taken, this phone has no Elanous any more, our key is not good for this, or anything else. */
export type AppleAnswer = 'taken' | 'gone' | 'key' | 'failed';
/** Apple names our key and not the phone: the same key gets the same answer every time. */
const KEY_REFUSED: Readonly<Record<string, string>> = {
  BadEnvironmentKeyInToken: '알림 열쇠가 실제 앱용이 아닙니다',
  BadEnvironmentKeyIdInToken: '알림 열쇠가 실제 앱용이 아닙니다',
  InvalidProviderToken: '알림 열쇠가 맞지 않습니다',
  TopicDisallowed: '이 알림 열쇠는 이 앱에 쓸 수 없습니다',
};
const NEW_KEY = '새 열쇠를 넣을 때까지 다시 보내지 않습니다';
/** `same`: a name for the thing this is about. A second send of it takes the place of the first on the phone. */
export type AppleSender = (phone: { readonly token: string; readonly sandbox: boolean }, block: string, same?: string) => Promise<AppleAnswer>;

export function appleSender(key: Pick<ApnsTransportOpts, 'keyId' | 'teamId' | 'keyPem' | 'now' | 'http2Connect'>): AppleSender {
  const { topic, locked_words, expires_s, wait_ms } = policy.apple;
  const to = (environment: 'production' | 'sandbox') => createApnsTransport({ ...key, bundleId: topic, environment, expiresAfterS: expires_s });
  const real = to('production'), trial = to('sandbox');
  const refused = new Set<'real' | 'trial'>(); // one sender belongs to one key; a new key makes a new sender
  return async (phone, block, same) => {
    const way = phone.sandbox ? 'trial' : 'real';
    if (refused.has(way)) return 'key';
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Apple may hold a line open without an answer; the computer that asked waits no longer than the policy says.
    const late = new Promise<{ ok: boolean; reason?: string }>(resolve => { timer = setTimeout(() => resolve({ ok: false, reason: 'apns-late' }), wait_ms); });
    try {
      const sent = await Promise.race([(phone.sandbox ? trial : real).send(phone.token, { aps: { alert: { 'loc-key': locked_words }, 'mutable-content': 1 }, locked: block }, same ? { collapseId: same } : {}), late]);
      if (sent.ok) return 'taken';
      // 410, or a token of the other of Apple's two addresses: this phone cannot be reached with it.
      if (/^apns-410|BadDeviceToken/.test(sent.reason ?? '')) return 'gone';
      const about = Object.keys(KEY_REFUSED).find(name => /^apns-(?:400|403)\b/.test(sent.reason ?? '') && sent.reason!.includes(`"${name}"`));
      if (about) {
        refused.add(way);
        debug.log('members.notice-push', 'key-refused', { apple: about, address: phone.sandbox ? 'trial' : 'real', says: `${KEY_REFUSED[about]}. ${NEW_KEY}.` }, { level: 'error' });
        return 'key';
      }
      debug.log('members.notice-push', 'apple-refused', { reason: /^apns-(?:\d+|late|stream)/.exec(sent.reason ?? '')?.[0] ?? 'unknown' }, { level: 'warn' });
      return 'failed';
    } finally { clearTimeout(timer); }
  };
}

/** The only data permitted on a Live Activity's lock screen. Times are Unix seconds. */
export interface StripState {
  readonly kind: 'mission';
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly startedAt: number;
}

/** Activity tokens are distinct from notice tokens. A `gone` answer tells the caller to remove one. */
export function liveActivitySender(key: Pick<ApnsTransportOpts, 'keyId' | 'teamId' | 'keyPem' | 'now' | 'http2Connect'>) {
  const to = (environment: 'production' | 'sandbox') => createApnsTransport({ ...key, bundleId: policy.apple.topic, environment, defaultPushType: 'liveactivity', expiresAfterS: policy.apple.expires_s });
  const real = to('production'), trial = to('sandbox');
  return async (phone: { readonly token: string; readonly sandbox: boolean }, state: StripState, event: 'update' | 'end'): Promise<AppleAnswer> => {
    if (state.kind !== 'mission' || ![state.completedSteps, state.totalSteps, state.startedAt].every(n => Number.isSafeInteger(n) && n >= 0) || state.completedSteps > state.totalSteps || (event !== 'update' && event !== 'end')) return 'failed';
    const content = { kind: state.kind, completedSteps: state.completedSteps, totalSteps: state.totalSteps, startedAt: state.startedAt };
    const payload = { aps: { timestamp: Math.floor((key.now?.() ?? Date.now()) / 1000), event, 'content-state': content } };
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Bound the wait when Apple leaves the Live Activity request unanswered.
    const late = new Promise<{ ok: boolean; reason?: string }>(resolve => { timer = setTimeout(() => resolve({ ok: false, reason: 'apns-late' }), policy.apple.wait_ms); });
    try {
      // The shared transport's alert-only type predates ActivityKit; its wire serializer accepts this APS shape.
      const sent = await Promise.race([(phone.sandbox ? trial : real).send(phone.token, payload as never), late]);
      if (sent.ok) return 'taken';
      if (/^apns-410\b|^apns-400\b.*"BadDeviceToken"/.test(sent.reason ?? '')) return 'gone';
      if (/^apns-(?:400|403)\b/.test(sent.reason ?? '') && Object.keys(KEY_REFUSED).some(name => sent.reason!.includes(`"${name}"`))) return 'key';
      return 'failed';
    } catch { return 'failed'; } finally { clearTimeout(timer); }
  };
}
