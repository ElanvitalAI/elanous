'use client';

// QUICK-PAGE-ON-THE-PHONE — what the page «Quick things» reads from the computer and does there. Each part has its own door: one that is not there is not drawn,
// one that does not answer is said by its name, and only a computer that answers at none of them is «not reached».
import { stampOf } from '@/components/chat/ChatSnippets';
import type { DaemonClient } from './daemon-client';
import { ONE_BOX_POLICY } from './one-box-native';
import { calcSource, isHiddenOrKeyPath, type OneBoxRow } from '../../../../src/one-box';

export const PARTS = ['actions', 'texts', 'links', 'copied'] as const;
export type Part = (typeof PARTS)[number];
const DOORS: Record<Part, string> = { actions: '/v1/actions', texts: '/v1/quick/texts', links: '/v1/quick/links', copied: '/v1/quick/copied' };
const WAIT_MS = 8000; // wait-reason: a computer that does not answer must be said soon, not after the browser gives up

export interface QuickAction { readonly part: 'actions'; readonly id: string; readonly title: string; readonly names: readonly string[]; /** It works on words: `ask`, `keep` and a script that takes them. */ readonly words: boolean; /** A script of the person: how it went last. */ readonly script?: true; readonly ownCall?: true; readonly blanks?: readonly string[]; readonly callResult?: string; readonly callRunId?: string; readonly callStatus?: number; readonly callFirstLine?: string; readonly last?: string; /** When it ended last (ms). */ readonly lastAt?: number }
export interface QuickText { readonly part: 'texts'; readonly id: string; readonly title: string; readonly word: string; readonly name: string; readonly text: string }
export interface QuickLink { readonly part: 'links'; readonly id: string; readonly title: string; readonly keyword: string; readonly url: string; readonly blanks: readonly string[] }
export interface QuickCopied { readonly part: 'copied'; readonly id: string; readonly title: string; readonly key: string; readonly kind: 'text' | 'link'; readonly text: string; readonly when: number; readonly computer: string; readonly pinned: boolean }
export type QuickThing = QuickAction | QuickText | QuickLink | QuickCopied;
export interface QuickRead { readonly things: readonly QuickThing[]; readonly here: readonly Part[]; readonly failed: readonly Part[]; /** null: this computer has no such list. */ readonly collects: boolean | null; readonly copiedError?: string; readonly copiedSays?: CopiedSays | null }

/** The computer could not be reached at all. */
export class NotReached extends Error {}
/** The computer said no, with a line for the person or without one. */
export class QuickRefused extends Error { constructor(readonly code: string, readonly said?: string) { super(code); } }

type Row = Record<string, unknown>;
/** What the computer says about copied things: the marks cannot be read here · entries from before hidden marks were honoured. */
export interface CopiedSays { readonly cannotUse: boolean; readonly notYet: boolean; readonly earlierKept: boolean }
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((one): one is Row => !!one && typeof one === 'object') : []);
const oneLine = (text: string): string => text.replace(/\s+/gu, ' ').trim();
export const blanksOf = (text: string, form: RegExp): string[] => [...new Set([...text.matchAll(form)].map((one) => one[1]!))];
const ASKS = /\{\{ask:([^{}]+)\}\}/gu, BLANKS = /\{([^{}]+)\}/gu;

const NEXT_MEETING = 'next-meeting'; // it stands as a row of its own, with its buttons
function thingsOf(part: Part, body: Row, korean: boolean): QuickThing[] {
  if (part === 'actions') return rows(body.actions).flatMap((one): QuickThing[] => {
    const id = str(one.id), title = (one.title ?? {}) as { ko?: unknown; en?: unknown }, ko = str(title.ko), en = str(title.en);
    // The next meeting has its own row; other actions include owner-approved scripts.
    return id && id !== NEXT_MEETING && (ko || en) ? [{ part, id: `actions:${id}`, title: (korean ? ko || en : en || ko), names: [ko, en].filter(Boolean), words: one.kind === 'ask' || one.kind === 'keep' || one.takes === 'text', ...(Array.isArray(one.blanks) ? { ownCall: true as const, blanks: one.blanks.filter((name): name is string => typeof name === 'string'), callResult: str((one.lastCall as Row | undefined)?.result), callRunId: str((one.lastCall as Row | undefined)?.runId), callStatus: typeof (one.lastCall as Row | undefined)?.status === 'number' ? (one.lastCall as Row).status as number : undefined, callFirstLine: str((one.lastCall as Row | undefined)?.firstLine) } : {}), ...(one.kind === 'script' ? { script: true as const, last: str((one.last as Row | undefined)?.said), lastAt: Number((one.last as Row | undefined)?.at) || 0 } : {}) }] : [];
  });
  if (part === 'texts') return rows(body.texts).flatMap((one): QuickThing[] => { const word = str(one.word); return word ? [{ part, id: `texts:${word}`, title: str(one.name) || word, word, name: str(one.name), text: str(one.text) }] : []; });
  if (part === 'links') return rows(body.links).flatMap((one): QuickThing[] => { const keyword = str(one.keyword), url = str(one.url); return keyword && /^https?:\/\//iu.test(url) ? [{ part, id: `links:${keyword}`, title: str(one.title) || keyword, keyword, url, blanks: blanksOf(url, BLANKS) }] : []; });
  return rows(body.entries).flatMap((one): QuickThing[] => {
    const key = str(one.id), text = str(one.text);
    if (!key || !text.trim()) return [];
    const kind = one.kind === 'link' || one.kind === 'text' ? one.kind : /^https?:\/\/\S+$/iu.test(text.trim()) ? 'link' : 'text';
    return [{ part, id: `copied:${key}`, title: oneLine(text).slice(0, 200), key, kind, text, when: Number(one.when) || 0, computer: str(one.computer), pinned: one.pinned === true }];
  });
}

export async function readQuick(client: DaemonClient, korean: boolean, only: readonly Part[] = PARTS): Promise<QuickRead> {
  const got = await Promise.all(only.map(async (part): Promise<{ part: Part; state: 'here' | 'gone' | 'failed' | 'silent'; things: QuickThing[]; collects?: boolean; copiedError?: string; copiedSays?: CopiedSays }> => {
    let answer: Response;
    try { answer = await client.fetchResponse(DOORS[part], { signal: AbortSignal.timeout(WAIT_MS) }); } catch { return { part, state: 'silent', things: [] }; }
    if (answer.status === 404) return { part, state: 'gone', things: [] };
    const body = answer.ok ? await answer.json().catch(() => null) as Row | null : null;
    return body ? { part, state: 'here', things: thingsOf(part, body, korean), ...(part === 'copied' ? { collects: body.enabled === true, ...(str(body.error) ? { copiedError: str(body.error) } : {}), copiedSays: { cannotUse: body.cannotUse === 'hidden-marks-unreadable', notYet: body.cannotUse === 'not-on-this-computer-yet', earlierKept: body.notice === 'hidden-no-longer-kept' } } : {}) } : { part, state: 'failed', things: [] };
  }));
  if (got.every((one) => one.state === 'silent')) throw new NotReached();
  const copied = got.find((one) => one.part === 'copied');
  return { things: got.flatMap((one) => one.things), here: got.filter((one) => one.state === 'here').map((one) => one.part), failed: got.filter((one) => one.state === 'failed' || one.state === 'silent').map((one) => one.part), collects: copied?.collects ?? null, ...(copied?.copiedError ? { copiedError: copied.copiedError } : {}), copiedSays: copied?.copiedSays ?? null };
}

export interface NextMeeting { /** Its time and its name. */ readonly line: string; readonly startMs: number; readonly endMs: number; readonly join: string; readonly map: string }
/** `unread`: how many joined calendars could not be read while others could. */
export interface NextRead { readonly meeting: NextMeeting | null; readonly unread: number }
/** How long until it begins, as the clock stands now: words for the screen, null once it has ended. */
export function whenOf(next: Pick<NextMeeting, 'startMs' | 'endMs'>, now: number): { readonly words: string; readonly values: Record<string, string | number>; readonly soon: boolean } | null {
  if (now >= next.endMs) return null;
  const left = Math.ceil((next.startMs - now) / 60_000), hours = Math.floor(left / 60), minutes = left % 60;
  return { words: left <= 0 ? 'It has started' : !hours ? 'in {minutes} min' : !minutes ? 'in {hours} h' : 'in {hours} h {minutes} min', values: { hours, minutes }, soon: left <= 60 };
}
/** The next entry of the joined calendar; null = none, or no calendar, or a computer that cannot say it yet. */
export async function readNext(client: DaemonClient): Promise<NextRead> {
  const got = await post(client, '/v1/actions/run', { action: NEXT_MEETING }).catch((cause: unknown) => { if (cause instanceof QuickRefused && cause.code === 'unknown-action') return {} as Row; throw cause; });
  const next = got.meeting as Row | undefined, to = (value: unknown): string => (/^https:\/\//u.test(str(value)) ? str(value) : '');
  const startMs = Date.parse(str(next?.startAt)), endMs = Date.parse(str(next?.endAt));
  const meeting = next && Number.isFinite(startMs) && Number.isFinite(endMs) ? { line: `${str(next.startTime)} ${str(next.title)}`.trim(), startMs, endMs, join: to(next.joinUrl), map: to(next.mapUrl) } : null;
  return { meeting, unread: Number(got.unread) || 0 };
}
/** Every typed word must be in the name, the word, the address or the text. What was used last stands first; the rest keeps the order of its part. */
export function findQuick(things: readonly QuickThing[], query: string, used: Readonly<Record<string, number>>): QuickThing[] {
  const typed = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  const hay = (one: QuickThing): string => (one.part === 'actions' ? one.names.join(' ') : one.part === 'texts' ? `${one.name} ${one.word} ${one.text}` : one.part === 'links' ? `${one.title} ${one.keyword} ${one.url}` : one.text).toLocaleLowerCase();
  const named = (one: QuickThing): number => (typed.length && !typed.every((word) => one.title.toLocaleLowerCase().includes(word)) ? 1 : 0); // found by its name before found inside it
  return things.filter((one) => { const text = hay(one); return typed.every((word) => text.includes(word)); }).map((one, at) => ({ one, at }))
    .sort((a, b) => named(a.one) - named(b.one) || (used[b.one.id] ?? 0) - (used[a.one.id] ?? 0) || a.at - b.at).map(({ one }) => one);
}
/** A sum, a unit or a time in another city: the same as on the computer. */
export const sumOf = (query: string): string | null => { const row = calcSource.rows(query, 1)[0] as OneBoxRow | undefined; return row?.action.type === 'copy' ? row.action.text : null; };
export const asksOf = (text: string): string[] => blanksOf(text, ASKS);
export const fillLink = (link: QuickLink, values: Readonly<Record<string, string>>): string => link.url.replace(BLANKS, (token, name: string) => (Object.hasOwn(values, name) ? encodeURIComponent(values[name]!) : token));

async function post(client: DaemonClient, path: string, body: unknown, method = 'POST', wait = WAIT_MS): Promise<Row> {
  let answer: Response;
  try { answer = await client.fetchResponse(path, { method, headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(wait), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); } catch { throw new NotReached(); }
  const got = await answer.json().catch(() => ({})) as Row;
  if (!answer.ok && got.error !== 'needs-yes') throw new QuickRefused(str(got.error) || String(answer.status), str(got.said) || undefined);
  return got;
}
export interface Ask { readonly graphId: string; readonly runId: string; readonly nodeId: string; readonly since: string; readonly irreversible?: boolean }
export async function saveOwnCall(client: DaemonClient, input: { title: string; address: string; method: 'POST' | 'PUT' | 'PATCH'; values: Record<string, string>; blanks: string[] }): Promise<void> {
  await post(client, '/v1/actions', input);
}
/** `open` without the name of the app before it, as the links of this page want it. */
export async function runQuick(client: DaemonClient, id: string, text: string, values?: Record<string, string>): Promise<{ said: string; text?: string; open?: string; ask?: Ask }> {
  const link = /^https?:\/\/\S+$/iu.test(text.trim()) ? text.trim() : '';
  const got = await post(client, '/v1/actions/run', { action: id.replace(/^actions:/u, ''), ...(values ? { with: { values } } : text.trim() ? { with: link ? { link } : { text: text.trim() } } : {}) }, 'POST', 130_000 /* wait-reason: the action may wait for the model's bounded turn */), open = str(got.open).replace(/^\/app(?=\/)/u, '');
  const said = str(got.said), ask = got.error === 'needs-yes' && !!got.ask;
  // An answer with nothing in it, no page and no question is a failure: the page keeps what the person wrote.
  if (!said.trim() && !str(got.text).trim() && !open && !ask) throw new QuickRefused('empty-answer');
  return { said, ...(typeof got.text === 'string' && got.text.trim() ? { text: got.text } : {}), ...(open ? { open } : {}), ...(got.error === 'needs-yes' && got.ask ? { ask: got.ask as Ask } : {}) };
}
/** Filled in here and in one go: a phone lets a page copy only in the press itself, and what a person typed is never read as a blank again. */
export function fillText(template: string, values: Readonly<Record<string, string>>, clipboard: string, now = new Date()): string {
  const { date, time } = stampOf(now);
  return template.replace(/\{\{(date|time|clipboard|cursor|ask:([^{}]+))\}\}/gu, (token, what: string, name?: string) => (what === 'date' ? date : what === 'time' ? time : what === 'clipboard' ? clipboard : what === 'cursor' ? '' : Object.hasOwn(values, name!) ? values[name!]! : token));
}
/** The computer counts how often a text is used. The copy does not wait for it. */
export const countText = (client: DaemonClient, word: string, names: readonly string[]): void => { void post(client, '/v1/quick/texts/expand', { word, values: Object.fromEntries(names.map((name) => [name, ''])) }).catch(() => undefined); };
/** The word a text or a link is kept under, made from its name. */
export function wordFrom(name: string, taken: readonly string[]): string {
  const plain = name.trim().replace(/\s+/gu, '-').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 36) || 'text', has = new Set(taken.map((one) => one.toLowerCase()));
  for (let n = 1; ; n += 1) { const word = n === 1 ? plain : `${plain}-${n}`; if (!has.has(word.toLowerCase())) return word; }
}
export const saveText = (client: DaemonClient, word: string, name: string, text: string): Promise<Row> => post(client, DOORS.texts, { word, name, text });
export const saveLink = (client: DaemonClient, keyword: string, title: string, url: string): Promise<Row> => post(client, DOORS.links, { keyword, title, url });
export const dropThing = (client: DaemonClient, one: QuickThing): Promise<Row> => (one.part === 'texts' ? post(client, DOORS.texts, { word: one.word }, 'DELETE') : one.part === 'links' ? post(client, DOORS.links, { keyword: one.keyword }, 'DELETE')
  : one.part === 'copied' ? post(client, `${DOORS.copied}?id=${encodeURIComponent(one.key)}`, undefined, 'DELETE') : Promise.reject(new QuickRefused('fixed')));
export const collectCopies = (client: DaemonClient, on: boolean, clear = false): Promise<Row> =>
  post(client, DOORS.copied, on ? { enabled: true } : { enabled: false, ...(clear ? { clear: true } : {}) });
export const pinCopied = (client: DaemonClient, id: string, pinned: boolean): Promise<Row> =>
  post(client, DOORS.copied, { id, pinned });
export const dropAllCopied = (client: DaemonClient): Promise<Row> =>
  post(client, DOORS.copied, undefined, 'DELETE');
export const sendPhoneCopy = (client: DaemonClient, text: string): Promise<Row> => post(client, DOORS.copied, { fromPhone: text });
/** The person read the line about hidden marks and keeps the earlier copies. */
export const keepEarlierCopies = (client: DaemonClient): Promise<Row> => post(client, DOORS.copied, { noticeRead: true });
/** Every copied thing is deleted, by the person's own press. */
export const emptyCopies = (client: DaemonClient): Promise<Row> => post(client, DOORS.copied, undefined, 'DELETE');

const USED = 'elanous.quick.used', USED_MAX = 200; // not-policy: how many rows this phone remembers as used
export function readUsed(): Record<string, number> { try { return JSON.parse(window.localStorage.getItem(USED) ?? '{}') as Record<string, number>; } catch { return {}; } }
export function noteUsed(id: string, now = Date.now()): Record<string, number> {
  const next = Object.fromEntries(Object.entries({ ...readUsed(), [id]: now }).sort((a, b) => b[1] - a[1]).slice(0, USED_MAX));
  try { window.localStorage.setItem(USED, JSON.stringify(next)); } catch { /* this visit only */ }
  return next;
}

export interface QuickLocalItem {
  readonly kind: 'program' | 'file';
  readonly name: string;
  readonly path: string;
  readonly detail: string;
}

export interface QuickLocalFindResult {
  readonly items: readonly QuickLocalItem[];
  readonly timedOut: boolean;
}

export type QuickLocalOpenResult =
  | { readonly ok: true; readonly offered: true; readonly where: 'computer'; readonly path: string; readonly name: string; readonly said: string }
  | { readonly ok: true; readonly opened: true; readonly where: 'local'; readonly path: string; readonly name: string; readonly said: string };

/** Search programs and files on the computer; a timeout or failure returns empty items without blocking other rows. */
export async function findQuickLocal(client: DaemonClient, query: string, timeoutMs = ONE_BOX_POLICY.find_timeout_ms): Promise<QuickLocalFindResult> {
  const trimmed = query.trim();
  if (!trimmed) return { items: [], timedOut: false };
  try {
    const answer = await client.fetchResponse(`/v1/quick/find?q=${encodeURIComponent(trimmed)}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!answer.ok) return { items: [], timedOut: true };
    const body = await answer.json().catch(() => null) as { items?: unknown; timedOut?: unknown } | null;
    const items = Array.isArray(body?.items)
      ? body.items.filter((one): one is QuickLocalItem => {
          if (!one || typeof one !== 'object') return false;
          const row = one as Record<string, unknown>;
          return (row.kind === 'program' || row.kind === 'file') && typeof row.name === 'string' && typeof row.path === 'string' && typeof row.detail === 'string' && !isHiddenOrKeyPath(row.name);
        })
      : [];
    return { items, timedOut: body?.timedOut === true };
  } catch {
    return { items: [], timedOut: true };
  }
}

/** Open a program or file locally when sitting at the computer, or offer it when on the phone. */
export async function openQuickLocal(client: DaemonClient, path: string, kind: 'program' | 'file', onPhone: boolean, confirm = false): Promise<QuickLocalOpenResult> {
  const leaf = path.split(/[\\/]+/).filter(Boolean).pop() ?? path;
  if (isHiddenOrKeyPath(leaf)) throw new QuickRefused('hidden-or-key-refused', 'Hidden folders and key files are never offered.');
  const got = await post(client, '/v1/quick/open', { path, kind, ...(onPhone ? { on: 'phone' } : {}), ...(confirm ? { confirm: true } : {}) });
  if (got.offered === true) {
    return { ok: true, offered: true, where: 'computer', path: str(got.path) || path, name: str(got.name), said: str(got.said) || 'Open on your computer?' };
  }
  return { ok: true, opened: true, where: 'local', path: str(got.path) || path, name: str(got.name), said: str(got.said) || 'Opened on this computer.' };
}
