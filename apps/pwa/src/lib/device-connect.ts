// What a device that is not connected says, and how a browser comes in with the link of Settings → Phone. The link is made on the
// computer, holds a code for one use and ten minutes, and /phone/open hands it over behind the # («use it in this browser»). The
// code is changed for this device's own key here; the computer lists it with the phones and can end it there.
import { clearSetupScope, saveDaemonConfig } from './daemon-config';

/** A device that was connected once and is refused now was disconnected; one that never was is only not connected yet. */
const MARK = 'elanous.device.wasConnected';
export function markConnected(): void { try { localStorage.setItem(MARK, '1'); } catch { /* storage off: it then says «not yet» */ } }
export function wasConnected(): boolean { try { return localStorage.getItem(MARK) === '1'; } catch { return false; } }

export const CONNECT_WORDS = {
  missing: ['This device is not connected yet.', 'In Elanous on the computer, open Settings → Phone, then point at the QR or press the link.'],
  unlisted: ['This device is not registered with this headquarters yet.', 'Ask the person who looks after the headquarters to register it, then press a new link.'],
  ended: ['This device was disconnected.', 'To use it again, open Settings → Phone in Elanous on the computer, then point at a new QR or press a new link.'],
} as const;
export const connectWords = (): readonly [string, string] => CONNECT_WORDS[wasConnected() ? 'ended' : 'missing'];

/** The one-time code of a phone link for this very address; a link of another computer is not sent here. */
export function phoneLinkCode(text: string, host: string): string | null {
  const said = new URLSearchParams(/^(?:elanous:\/\/connect\?|https?:\/\/[^/#?]+\/phone\/open#|#connect=)(.+)$/.exec(text.trim())?.[1] ?? '');
  const code = said.get('code');
  return code && /^elc_[A-Za-z0-9_-]+$/.test(code) && said.get('host') === host ? code : null;
}

/** `#connect=…` leaves the address at once: neither the history nor a copied address carries it. */
export function takePhoneLink(place: Pick<Location, 'hash' | 'pathname' | 'search' | 'hostname'>, history: Pick<History, 'replaceState'>): string | null {
  if (!place.hash?.startsWith('#connect=')) return null;
  const code = phoneLinkCode(place.hash, place.hostname);
  history.replaceState(null, '', place.pathname + place.search);
  return code;
}

/** The name the computer shows in its list of phones. */
export function deviceName(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'>): string {
  const agent = nav.userAgent, kind = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) || (/Macintosh/.test(agent) && nav.maxTouchPoints > 1) ? 'iPad'
    : /Android/.test(agent) ? 'Android' : /Windows/.test(agent) ? 'Windows' : /Macintosh/.test(agent) ? 'Mac' : 'Linux';
  return `${kind} · browser`;
}

/** The new key, or why there is none. `busy`: the computer had no time to look, and the code is still good. `unlisted`: a headquarters lets in only devices on its list, and refused before it looked at the code. */
export async function connectWithCode(code: string, fetchImpl: typeof fetch = fetch): Promise<{ readonly key: string } | { readonly why: 'link' | 'unlisted' | 'busy' }> {
  try {
    const answer = await fetchImpl(`${window.location.origin}/v1/phone/claim`, { method: 'POST', cache: 'no-store', credentials: 'omit',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, device: deviceName(navigator) }) });
    if (answer.status === 503) return { why: 'busy' };
    const said = await answer.json() as { token?: unknown; error?: unknown }, key = answer.ok ? said.token : null;
    if (typeof key !== 'string' || !key.startsWith('elp_')) return { why: said.error === 'device-not-approved' ? 'unlisted' : 'link' };
    saveDaemonConfig({ baseUrl: window.location.origin, token: key });
    clearSetupScope();
    markConnected();
    return { key };
  } catch { return { why: 'link' }; }
}
