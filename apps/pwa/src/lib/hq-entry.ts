// HQ-FROM-A-TABLET — a device without the app comes into the headquarters with the company account: the member page hands a
// one-minute, one-use ticket over behind the # of this address (no server sees or keeps that part), and this machine gives a
// token of one working day for it. The door checks the device and the ticket itself (src/nexus/api/hq-operator-session.ts).
import { clearSetupScope, saveDaemonConfig, loadDaemonConfig } from '@/lib/daemon-config';

const DOOR = '/hq/operator/session';
const PAGE = { 'x-elanous-desktop': 'hq-page' };
/** Says only how this device came in; the token itself is where every screen looks for it. */
const MARK = 'elanous.hq.cameIn';
/** The company sign-in lives on the member page; `#hq` tells it where the person wants to go. */
export const COMPANY_SIGN_IN = 'https://elanous.ai/members/#hq';

export type EntryRefusal = 'device' | 'not-operator' | 'member' | 'busy' | 'browser' | 'not-ready' | 'unreachable';

/** The ticket in the address, taken out of it at once: neither the history nor a copied address carries it. */
export function takeTicket(place: Pick<Location, 'hash' | 'pathname' | 'search'>, history: Pick<History, 'replaceState'>): string | null {
  const ticket = /^#ticket=(hqt_[A-Za-z0-9_-]{20,})$/.exec(place.hash)?.[1] ?? null;
  if (place.hash) history.replaceState(null, '', place.pathname + place.search);
  return ticket;
}

export async function comeIn(ticket: string, fetchImpl: typeof fetch = fetch): Promise<'in' | EntryRefusal> {
  let response: Response;
  try {
    response = await fetchImpl(DOOR, { method: 'POST', cache: 'no-store', credentials: 'omit', headers: { ...PAGE, 'content-type': 'application/json' }, body: JSON.stringify({ ticket }) });
  } catch { return 'unreachable'; }
  const body = await response.json().catch(() => null) as { token?: unknown; error?: unknown } | null;
  if (response.status === 200 && typeof body?.token === 'string' && /^elt_[A-Za-z0-9_-]+$/.test(body.token)) {
    saveDaemonConfig({ baseUrl: window.location.origin, token: body.token });
    clearSetupScope();
    localStorage.setItem(MARK, '1');
    return 'in';
  }
  const why: Readonly<Record<string, EntryRefusal>> = { 'device-not-approved': 'device', 'not-an-operator': 'not-operator', 'no-ticket': 'not-operator',
    'member-server-unreachable': 'member', 'member-server-busy': 'busy',
    // The door believes this page only when the browser itself says where the call comes from; Safari does since iPadOS 16.4.
    'not-the-app': 'browser' };
  return why[String(body?.error)] ?? 'not-ready';
}

export function cameInByTicket(): boolean {
  return typeof window !== 'undefined' && window.localStorage?.getItem(MARK) === '1';
}

/** Leaving ends the token at the headquarters too. When that does not arrive, it still ends by itself after its day. */
export async function leave(fetchImpl: typeof fetch = fetch): Promise<void> {
  const { token } = loadDaemonConfig();
  saveDaemonConfig({ token: '' });
  localStorage.removeItem(MARK);
  if (token.startsWith('elt_')) await fetchImpl(DOOR, { method: 'DELETE', credentials: 'omit', keepalive: true, headers: { ...PAGE, authorization: `Bearer ${token}` } }).catch(() => undefined);
}
