// ONE-DOOR-FOR-NOTICES — the page's half of graphs/policies/notices.yaml: the same words as the push, one beat for the whole page that says
// where the person is and is told what to show here (src/notices/notice-door.ts), and the list behind the bell.
import { useEffect, useSyncExternalStore, type RefObject } from 'react';
import { parse } from 'yaml';
import { deviceKind } from './device-kind';
import { samePane } from '@/lib/desktop-work-embed';
import noticesPack from '../../../../graphs/policies/notices.yaml';

interface NoticesPack {
  readonly kinds: Readonly<Record<string, { readonly ko: readonly [string, string]; readonly en: readonly [string, string] }>>;
  readonly looking: { readonly beat_ms: number; readonly hands_off_ms: number };
  readonly page: { readonly bar_ms: number };
}
// webpack hands the YAML over as text, bun test as the parsed object.
const raw: unknown = noticesPack;
const pack = (typeof raw === 'string' ? parse(raw) : raw) as NoticesPack;
export const NOTICE_BEAT_MS = pack.looking.beat_ms;
export const NOTICE_BAR_MS = pack.page.bar_ms;

export function noticeWords(kind: string, korean: boolean): { title: string; body: string } {
  const words = pack.kinds[kind]![korean ? 'ko' : 'en'];
  return { title: words[0], body: words[1] };
}

export interface Notice { key: string; kind: string; name: string; n: number; url: string; at: number; waits: boolean; over: boolean; answers: boolean; deadline?: number | null; laterUntil?: number | null; laterCount?: number }
export interface NoticeRules { computer: boolean; phone: boolean; quiet: { on: boolean; from: string; to: string } }

/** What the computer and the list say: what happened, and which work it is. */
export function noticeLines(notice: Pick<Notice, 'kind' | 'name' | 'n'>, korean: boolean): { title: string; body: string } {
  const words = pack.kinds[notice.kind] ? noticeWords(notice.kind, korean) : { title: 'Elanous', body: '' };
  const many = notice.n > 1 ? (korean ? ` · ${notice.n}번` : ` · ${notice.n} times`) : '';
  return { title: words.title, body: notice.name ? `${notice.name}${many}` : words.body.replace('{n}', String(notice.n)) };
}

// ---- where the person is

const places = new Map<symbol, { place: string; spot?: RefObject<HTMLElement | null> }>();
let speak: (() => void) | null = null;

/** Say that `place` is open while this is mounted. `spot` is an element inside the place: a chat that is kept but hidden (the terminals are
 *  shown) is not being read. */
export function useLookingAt(place: string | null, spot?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!place) return;
    const id = Symbol(place);
    places.set(id, { place, ...(spot ? { spot } : {}) });
    speak?.();
    return () => { places.delete(id); speak?.(); };
  }, [place, spot]);
}
export const openPlaces = (): string[] => [...new Set([...places.values()].filter(({ spot }) => spot?.current?.checkVisibility?.() ?? true).map(({ place }) => place))];
/** The page's beat registers itself here, so a change of place is said at once. */
export function onPlaceChange(run: (() => void) | null): void { speak = run; }

// ---- this device

const DEVICE = 'elanous.notices.device', ON = 'elanous.notices.here';
const read = (key: string): string | null => { try { return window.localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string): void => { try { window.localStorage.setItem(key, value); } catch { /* asked again next time */ } };
let device = '';
export function deviceId(): string {
  device ||= read(DEVICE) ?? '';
  if (!device) { device = `device-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`; write(DEVICE, device); }
  return device;
}
export { deviceKind };
/** The desktop app always answers «granted», before anybody was asked: there only a press here counts. */
export function mayNotify(at: { permission: string | undefined; pressed: string | null; app: boolean; system?: SystemSays }): boolean {
  return at.permission === 'granted' && at.system !== 'refused' && (at.app ? at.pressed === '1' : at.pressed !== '0');
}
export const pressedHere = (): string | null => read(ON);
export function pressHere(on: boolean): void { write(ON, on ? '1' : '0'); speak?.(); changed(); }

/** Only the desktop app has it: how long nobody touched the computer (any program), the window to the front, whether the computer's own
 *  settings let notices through, and the page of those settings. */
export interface DesktopHands { idle?: () => Promise<number | null>; bring?: () => Promise<unknown>; system?: () => Promise<unknown>; settings?: () => Promise<unknown> }
export const desktopHands = (): DesktopHands => (window as { elanousNotice?: DesktopHands }).elanousNotice ?? {};

/** What the computer itself says. unknown = a browser, or an older app. */
export type SystemSays = 'allowed' | 'refused' | 'unasked' | 'unknown';
let system: SystemSays = 'unknown';
export const systemSaid = (): SystemSays => system;
export async function askSystem(): Promise<SystemSays> {
  const said = await desktopHands().system?.().catch(() => 'unknown');
  const now: SystemSays = said === 'allowed' || said === 'refused' || said === 'unasked' ? said : 'unknown';
  if (now !== system) { system = now; speak?.(); changed(); }
  return now;
}

// ---- the list

export interface NoticeState { known: boolean; waiting: number; items: Notice[]; rules: NoticeRules | null; /** iPhones with the app that get notices. */ phones: readonly NoticePhone[]; open: boolean }
export interface NoticePhone { readonly id: string; readonly label: string }
let state: NoticeState = { known: false, waiting: 0, items: [], rules: null, phones: [], open: false };
const EMPTY = state;
const listeners = new Set<() => void>();
const changed = (): void => { for (const run of listeners) run(); };
export function setNotices(change: Partial<NoticeState>): void { state = { ...state, ...change }; changed(); }
export const useNotices = (): NoticeState => useSyncExternalStore((run) => { listeners.add(run); return () => { listeners.delete(run); }; }, () => state, () => EMPTY);

export interface NoticeServer { baseUrl: string; token: string }
export function noticeCall(server: NoticeServer, path: string, body?: unknown): Promise<Response> {
  return fetch(`${server.baseUrl.replace(/\/$/, '')}/v1/notices${path}`, { method: body === undefined ? 'GET' : 'POST', keepalive: true,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${server.token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
/** Every answer but the beat's is the whole list. false = it did not work. */
export async function noticeList(server: NoticeServer, path = '', body?: unknown): Promise<boolean> {
  try {
    const answer = await noticeCall(server, path, body);
    if (!answer.ok) return false;
    const list = await answer.json() as { waiting: number; items: Notice[]; settings: NoticeRules; phones?: NoticePhone[] };
    setNotices({ known: true, waiting: list.waiting, items: list.items, rules: list.settings, phones: list.phones ?? [] });
    return true;
  } catch { return false; }
}

/** A notice opens its own page: the page is loaded, so an open chat goes to the right conversation. */
export const openNotice = (server: NoticeServer, notice: Pick<Notice, 'key' | 'url'>): void => {
  void noticeCall(server, '/open', { key: notice.key }).catch(() => undefined);
  if (notice.url === '/app/?notices=open') setNotices({ open: true }); else window.location.assign(samePane(notice.url));
};
