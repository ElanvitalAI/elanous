// ANDROID-NOTICES — hands a locked notice to Google for one Android phone. Google sees the device name and a block of letters: no title, no
// words, no kind. The phone opens the block (apps/android …/phone/NoticeService.kt).
import { debug } from '../debug/log.js';
import { noticePushPolicy } from './notice-push-policy.js';
import type { AppleAnswer } from './apple-sender.js';

export interface GoogleSenderPorts {
  readonly project: string;
  /** A short-lived pass of the account that may send; null when there is none. */
  readonly pass: () => Promise<string | null>;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}
export type GoogleSender = (token: string, block: string, same?: string) => Promise<AppleAnswer>;

export function googleSender({ project, pass, fetch: call = fetch, now = Date.now }: GoogleSenderPorts): GoogleSender {
  const { expires_s, wait_ms, sign_in_keeps_s } = noticePushPolicy.google;
  let held: { pass: string; until: number } | undefined;
  const once = async (token: string, block: string, same?: string): Promise<AppleAnswer | 'again'> => {
    if (!held || held.until <= now()) {
      const fresh = await pass();
      if (!fresh) { debug.log('notices.google', 'no-pass', {}, { level: 'warn' }); return 'failed'; }
      held = { pass: fresh, until: now() + sign_in_keeps_s * 1000 };
    }
    const res = await call(`https://fcm.googleapis.com/v1/projects/${project}/messages:send`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(wait_ms),
      headers: { authorization: `Bearer ${held.pass}`, 'content-type': 'application/json' },
      // `data` only: the phone writes the notice itself. HIGH: it wakes a sleeping phone, and every one of these is shown to a person.
      body: JSON.stringify({ message: { token, data: { locked: block, ...(same ? { same } : {}) }, android: { priority: 'HIGH', ttl: `${expires_s}s` } } }),
    }).catch(() => null);
    if (!res) { debug.log('notices.google', 'not-reached', {}, { level: 'warn' }); return 'again'; }
    if (res.ok) { void res.body?.cancel().catch(() => undefined); return 'taken'; }
    const said = await res.json().catch(() => null) as { error?: { details?: readonly { errorCode?: unknown }[] } } | null;
    const code = said?.error?.details?.map((one) => one.errorCode).find((one): one is string => typeof one === 'string');
    // The app was taken off, or its name at Google is another one now.
    if (code === 'UNREGISTERED') return 'gone';
    const stale = res.status === 401 || res.status === 403;
    if (stale) held = undefined;
    debug.log('notices.google', 'refused', { status: res.status, ...(code && /^[A-Z_]{1,40}$/.test(code) ? { code } : {}) }, { level: 'warn' });
    // SENDER_ID_MISMATCH: this phone's app belongs to another project. Sending again changes nothing.
    return code === 'SENDER_ID_MISMATCH' ? 'key' : stale || res.status >= 500 ? 'again' : 'failed';
  };
  // A pass that ended and a broken line cost a second try, not the notice: with `same` the second takes the place of the first on the phone.
  return async (token, block, same) => {
    const first = await once(token, block, same), got = first === 'again' ? await once(token, block, same) : first;
    return got === 'again' ? 'failed' : got;
  };
}
