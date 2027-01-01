// PHONE-DIARY — one line of time out of three places: the phone's own rows, the notices this computer sent, and what the service and the chat
// did in the same minutes. Of the service only the time and an agreed word are read, never what its row holds.
import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import limits from '../../graphs/policies/phone-diary.yaml';
import { listPhones, type PhoneInfo } from '../auth/phone-keys.js';
import { LogStore, logsDbPath } from '../mss/logging/log-store.js';
import { DELIVERY_DB_PATH } from '../nexus/outbound/delivery-ledger.js';
import { noticePolicy } from '../notices/notice-policy.js';
import { lastSeen, ordersOf, readRows, type KeptOrder, type StoredRow } from './store.js';

export type LineFrom = 'phone' | 'service' | 'chat' | 'notice' | 'order';
export interface TimeLine { readonly at: number; readonly from: LineFrom; readonly phone?: string; readonly what: string; readonly values?: Readonly<Record<string, string | number | boolean>>; readonly came?: number; /** A notice: did the phone write that it came? */ readonly arrived?: 'yes' | 'no' | 'not-known' }
export interface TimelineAsk { readonly since: number; readonly until?: number; readonly phone?: string }
export interface TimelineDeps { readonly dir?: string; readonly phones?: () => readonly PhoneInfo[]; readonly logs?: string; readonly notices?: string }

const values = ({ at: _at, what: _what, book: _book, n: _n, came: _came, id: _id, ...rest }: StoredRow): Record<string, string | number | boolean> => rest as Record<string, string | number | boolean>;

function serviceLines(ask: Required<Pick<TimelineAsk, 'since' | 'until'>>, path: string): TimeLine[] {
  if (!existsSync(path)) return [];
  const store = LogStore.openReadOnly(path);
  try {
    return (limits.service as { category: string; event: string; says: string }[]).flatMap(({ category, event, says }) => store.query({ sinceMs: ask.since, untilMs: ask.until, exactCategories: [category], events: [event], limit: limits.lines_max })
      .map((row) => ({ at: row.ts_ms, from: says.startsWith('chat-') ? 'chat' as const : 'service' as const, what: says })));
  } finally { store.close(); }
}

/** When the app ends, its page ends with it and both say so at the next start. One end is one line: the app's, with the work the page knew of. */
export function oneEnd(rows: readonly StoredRow[]): StoredRow[] {
  const gone = new Set<StoredRow>(), work = new Map<StoredRow, StoredRow['during']>();
  for (const app of rows) {
    if (app.what !== 'app.cut' || app.of !== 'app') continue;
    const page = rows.find((row) => row.what === 'app.cut' && row.of !== 'app' && !gone.has(row) && row.at >= app.at && row.at - Number(row.ms ?? 0) <= app.at);
    if (page) { gone.add(page); if (app.during === undefined && page.during !== undefined) work.set(app, page.during); }
  }
  return rows.flatMap((row) => gone.has(row) ? [] : work.has(row) ? [{ ...row, during: work.get(row) }] : [row]);
}

interface Rang { at: number; question: boolean }
function noticesSent(ask: Required<Pick<TimelineAsk, 'since' | 'until'>>, path: string): Rang[] {
  if (!existsSync(path)) return [];
  const db = new Database(path, { readonly: true });
  try {
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='notices'").get()) return [];
    const kinds = noticePolicy().kinds as Record<string, { waits?: boolean } | undefined>;
    return (db.query('SELECT kind, rang_at FROM notices WHERE phoned = 1 AND rang_at BETWEEN ? AND ?').all(ask.since, ask.until) as { kind: string; rang_at: number }[]).map((row) => ({ at: row.rang_at, question: kinds[row.kind]?.waits === true }));
  } finally { db.close(); }
}

const NEAR = 120_000; // not-policy: Apple hands a notice on within seconds; two minutes is «it did not come»
export function phoneTimeline(ask: TimelineAsk, deps: TimelineDeps = {}): TimeLine[] {
  const until = ask.until ?? Date.now(), place = { dir: deps.dir };
  const phones = (deps.phones ?? listPhones)().filter((phone) => !ask.phone || phone.id === ask.phone), lines: TimeLine[] = [];
  const got: { phone: string; at: number }[] = [];
  let writes = false;
  for (const { id } of phones) {
    const week = oneEnd(readRows(id, until - limits.keep_days * 86_400_000, place)); // not-policy: a day
    for (const row of week) {
      if (row.what === 'notice.got') { writes = true; got.push({ phone: id, at: row.at }); }
      if (row.at >= ask.since && row.at <= until) lines.push({ at: row.at, from: 'phone', phone: id, what: row.what, values: values(row), ...(row.came ? { came: row.came } : {}) });
    }
    for (const order of ordersOf(id, place)) if (order.at >= ask.since && order.at <= until) lines.push({ at: order.at, from: 'order', phone: id, what: order.act, values: { by: order.by, ...(order.of ? { of: order.of } : {}) } });
  }
  for (const rang of noticesSent({ since: ask.since, until }, deps.notices ?? DELIVERY_DB_PATH)) {
    const here = got.some((one) => one.at > rang.at - 5_000 && one.at < rang.at + NEAR); // not-policy: two clocks
    // A build that never writes «it came» cannot say that one did not come.
    lines.push({ at: rang.at, from: 'notice', what: 'sent', values: { kind: rang.question ? 'question' : 'news' }, arrived: here ? 'yes' : writes && Date.now() - rang.at > NEAR ? 'no' : 'not-known' });
  }
  lines.push(...serviceLines({ since: ask.since, until }, deps.logs ?? logsDbPath()));
  return lines.sort((a, b) => a.at - b.at);
}

export interface PhoneNow { readonly phone: PhoneInfo; readonly seen: number; readonly here: boolean; readonly build?: string; readonly page?: string; readonly screen?: string; readonly line?: boolean; readonly net?: string; readonly off?: string; readonly errors: readonly StoredRow[]; readonly orders: readonly KeptOrder[] }
/** Every connected phone: its build, when it was last heard, what stands open and what went wrong last. */
export function phonesNow(deps: TimelineDeps & { now?: number } = {}): PhoneNow[] {
  const now = deps.now ?? Date.now(), place = { dir: deps.dir };
  return (deps.phones ?? listPhones)().map((phone) => {
    const rows = oneEnd(readRows(phone.id, now - limits.keep_days * 86_400_000, place)), seen = lastSeen(phone.id, place); // not-policy: a day
    const latest = (is: (row: StoredRow) => boolean): StoredRow | undefined => rows.filter(is).at(-1);
    const last = (name: string, whats: readonly string[]): string | number | boolean | undefined => latest((row) => whats.includes(row.what) && row[name] !== undefined)?.[name];
    const line = latest((row) => row.what === 'line.lost' || row.what === 'line.back' || row.what === 'state' || pageStart(row)), screen = latest((row) => row.what === 'screen' || (row.what === 'state' && row.screen !== undefined));
    const gone = latest((row) => ['app.away', 'app.back', 'app.start'].includes(row.what))?.what === 'app.away';
    return {
      phone, seen, here: seen > 0 && now - seen < limits.here_ms && !gone, errors: rows.filter((row) => row.what === 'error' || row.what === 'app.cut').slice(-limits.errors_shown).reverse(),
      ...some('build', last('build', ['app.start', 'state'])), ...some('page', last('page', ['app.start', 'state'])), ...some('screen', screen?.to ?? screen?.screen),
      ...(line ? { line: line.what === 'state' ? line.line === true : line.what !== 'line.lost' } : {}), ...some('net', last('net', ['line.lost', 'line.back', 'device', 'state'])), ...some('off', last('off', ['state'])),
      orders: ordersOf(phone.id, place).slice(-limits.orders_waiting_max).reverse(),
    } as PhoneNow;
  });
}
/** The page comes from this computer: a page that starts was reached. The app's own start says nothing about it. */
const pageStart = (row: StoredRow): boolean => row.what === 'app.start' && row.build === undefined;
const some = (name: string, value: unknown): Record<string, unknown> => value === undefined ? {} : { [name]: value };
