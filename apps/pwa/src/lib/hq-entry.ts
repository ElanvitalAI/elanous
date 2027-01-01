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

let door: string | null = null;
/** The headquarters' outside address, as the headquarters itself named it with the last key. */
export const outsideDoor = (): string | null => door;

/** A device of the owner's own is remembered by the headquarters: it comes back in without the company sign-in. */
export const comeBack = (fetchImpl: typeof fetch = fetch): Promise<'in' | EntryRefusal> => comeIn(undefined, fetchImpl);

const knock = (body: object, fetchImpl: typeof fetch): Promise<Response> =>
  fetchImpl(DOOR, { method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: { ...PAGE, 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** A new device of the owner's own: what the QR says, and the number that his phone shows too. null = this headquarters cannot ask his phone now. */
export async function askThePhone(fetchImpl: typeof fetch = fetch): Promise<{ link: string; number: string; until: number } | null> {
  try {
    const response = await knock({ ask: true }, fetchImpl), body = await response.json() as { link?: unknown; number?: unknown; until?: unknown };
    return response.status === 200 && typeof body.link === 'string' && /^https:\/\/[a-z0-9.-]+\/#let=hql_[A-Za-z0-9_-]{43}$/.test(body.link) && /^\d{3}$/.test(String(body.number)) && typeof body.until === 'number'
      ? { link: body.link, number: String(body.number), until: body.until } : null;
  } catch { return null; }
}
/** `waiting`: no finger yet, or the line broke for a moment. */
export async function phoneAnswered(fetchImpl: typeof fetch = fetch): Promise<'in' | 'waiting' | 'over'> {
  try {
    const response = await knock({ wait: true }, fetchImpl);
    return response.status === 200 ? (await entered(response) === 'in' ? 'in' : 'over') : response.status === 202 || response.status >= 500 ? 'waiting' : 'over';
  } catch { return 'waiting'; }
}

export async function comeIn(ticket: string | undefined, fetchImpl: typeof fetch = fetch): Promise<'in' | EntryRefusal> {
  try { return await entered(await knock({ ticket }, fetchImpl)); } catch { return 'unreachable'; }
}
async function entered(response: Response): Promise<'in' | EntryRefusal> {
  const body = await response.json().catch(() => null) as { token?: unknown; error?: unknown; door?: unknown } | null;
  if (response.status === 200 && typeof body?.token === 'string' && /^elt_[A-Za-z0-9_-]+$/.test(body.token)) {
    saveDaemonConfig({ baseUrl: window.location.origin, token: body.token });
    clearSetupScope();
    localStorage.setItem(MARK, '1');
    door = typeof body.door === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(body.door) ? body.door : null;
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
  if (token.startsWith('elt_')) await fetchImpl(DOOR, { method: 'DELETE', credentials: 'same-origin', keepalive: true, headers: { ...PAGE, authorization: `Bearer ${token}` } }).catch(() => undefined);
}
