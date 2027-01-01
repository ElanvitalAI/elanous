// PHONE-DIARY — what a phone of this computer's owner told about itself: one folder per phone, one file per day, only rows of words.ts.
// Three faces: seen = `phone.diary` taken/ordered/order-ended · grounds = the rows, `eln phone logs` · handed on = `eln phone status` and the orders below.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import limits from '../../graphs/policies/phone-diary.yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { DIARY_FUNCTIONS, DIARY_ORDERS, diaryRow, type DiaryFunction, type DiaryOrder, type DiaryOrderName, type DiaryRow } from './words.js';

export interface DiaryPlace { readonly dir?: string; readonly now?: number }
/** `by`: the seat or the person at this computer who asked. `given`: the phone has it. */
export interface KeptOrder extends DiaryOrder { readonly phone: string; readonly by: string; readonly at: number; readonly given?: number; readonly ended?: number; readonly end?: string }
/** Of each book the highest number that came, when, and which numbers below it did not come yet. */
interface DiaryState { seen: number; books: Record<string, [n: number, at: number, missing?: number[]]> }

const DAY = 86_400_000; // not-policy: a day
const PHONE = /^[a-f0-9]{8}$/;
const root = (place: DiaryPlace): string => place.dir ?? join(elanousStateRoot(), 'phone-diary');
function home(phone: string, place: DiaryPlace): string {
  if (!PHONE.test(phone)) throw new Error('no such phone');
  return join(root(place), phone);
}
const dayFile = (at: number): string => `${new Date(at).toISOString().slice(0, 10)}.jsonl`;
const isDay = (name: string): boolean => /^\d{4}-\d\d-\d\d\.jsonl$/.test(name);
const days = (dir: string): string[] => existsSync(dir) ? readdirSync(dir).filter(isDay).sort() : [];
function write(file: string, value: unknown): void {
  const next = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(next, JSON.stringify(value), { mode: 0o600 });
  renameSync(next, file);
}
const readJson = <T>(file: string): T | null => { try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return null; } };
const stateOf = (dir: string): DiaryState => readJson<DiaryState>(join(dir, 'state.json')) ?? { seen: 0, books: {} };

/** Writes down what is new. The same rows sent twice are there once; a row the list does not know is counted and gone. */
export function takeRows(phone: string, sent: readonly unknown[], phoneNow: unknown, place: DiaryPlace = {}): { kept: number; again: number; refused: number } {
  const dir = home(phone, place), now = place.now ?? Date.now();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const state = stateOf(dir), lines = new Map<string, string[]>();
  // The phone's own clock may be wrong: its rows stand at the time of this computer, so that both can be read in one line.
  const off = typeof phoneNow === 'number' && Number.isFinite(phoneNow) ? now - phoneNow : 0, shift = Math.abs(off) > 2_000 ? off : 0; // not-policy: less than this is the way over the network
  let kept = 0, again = 0, refused = 0;
  // The phone sends its rows by time, and writes some later with their true, earlier time (a notice that came while it slept): by number, a gap is only what really did not come.
  const rows = sent.flatMap((one) => { const row = diaryRow(one); if (!row) refused += 1; return row ? [row] : []; }).sort((a, b) => a.n - b.n);
  for (const row of rows) {
    const [highest, , missing = []] = state.books[row.book] ?? [0, now];
    if (row.n <= highest && !missing.includes(row.n)) { again += 1; continue; }
    const first = Math.max(highest + 1, row.n - limits.missing_max), gap = Array.from({ length: Math.max(0, row.n - first) }, (_, i) => first + i);
    const left = [...missing.filter((n) => n !== row.n), ...gap].slice(-limits.missing_max);
    const top = Math.max(highest, row.n);
    state.books[row.book] = left.length ? [top, now, left] : [top, now];
    const at = Math.min(Math.round(row.at + shift), now + limits.ahead_ms);
    if (at < now - limits.keep_days * DAY) continue;
    if (row.what === 'order') endOrder(phone, row, place);
    const name = dayFile(at);
    lines.set(name, [...(lines.get(name) ?? []), JSON.stringify({ ...row, at, ...(now - at > limits.here_ms ? { came: now } : {}) })]);
    kept += 1;
  }
  for (const [name, rows] of lines) appendFileSync(join(dir, name), `${rows.join('\n')}\n`, { mode: 0o600 });
  const books = Object.entries(state.books).sort((a, b) => b[1][1] - a[1][1]).slice(0, limits.books);
  write(join(dir, 'state.json'), { seen: now, books: Object.fromEntries(books) });
  tidy(dir, now);
  if (sent.length) debug.log('phone.diary', 'taken', { phone, kept, again, refused });
  return { kept, again, refused };
}

function tidy(dir: string, now: number): void {
  const oldest = dayFile(now - limits.keep_days * DAY), files = days(dir).map((name) => ({ name, bytes: statSync(join(dir, name)).size }));
  let bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  for (const file of files) {
    if (file.name >= oldest && (bytes <= limits.keep_bytes || file.name === files.at(-1)!.name)) break;
    unlinkSync(join(dir, file.name));
    bytes -= file.bytes;
  }
}

export interface StoredRow { readonly at: number; readonly what: DiaryRow['what']; readonly came?: number; readonly [value: string]: string | number | boolean | undefined }
export function readRows(phone: string, since: number, place: DiaryPlace = {}): StoredRow[] {
  const dir = home(phone, place), first = dayFile(since);
  return days(dir).filter((name) => name >= first).flatMap((name) => readFileSync(join(dir, name), 'utf8').split('\n'))
    .flatMap((line) => { try { const kept = JSON.parse(line) as StoredRow, row = diaryRow(kept); return row && row.at >= since ? [{ ...row, ...(typeof kept.came === 'number' ? { came: kept.came } : {}) }] : []; } catch { return []; } })
    .sort((a, b) => a.at - b.at);
}
export const lastSeen = (phone: string, place: DiaryPlace = {}): number => stateOf(home(phone, place)).seen;

// ── What this computer asks of the phone ──
const ordersDir = (phone: string, place: DiaryPlace): string => join(home(phone, place), 'orders');
export function ordersOf(phone: string, place: DiaryPlace = {}): KeptOrder[] {
  const dir = ordersDir(phone, place);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => /^[a-f0-9]{12}\.json$/.test(name)).flatMap((name) => readJson<KeptOrder>(join(dir, name)) ?? []).sort((a, b) => a.at - b.at);
}
const waits = (order: KeptOrder, now: number): boolean => order.ended === undefined && now - order.at < limits.order_ms;

export class OrderRefused extends Error {}
/** Only the command on this computer calls this: no route, no tool of a chat and no rule gives an order. */
export function giveOrder(phone: string, act: string, of: string | undefined, by: string, place: DiaryPlace = {}): KeptOrder {
  const now = place.now ?? Date.now();
  if (!(DIARY_ORDERS as readonly string[]).includes(act)) throw new OrderRefused('unknown-order');
  const switches = act === 'off' || act === 'on';
  if (switches !== (of !== undefined) || (switches && !(DIARY_FUNCTIONS as readonly string[]).includes(of!))) throw new OrderRefused('unknown-function');
  const before = ordersOf(phone, place);
  if (before.filter((order) => waits(order, now)).length >= limits.orders_waiting_max) throw new OrderRefused('too-many');
  const dir = ordersDir(phone, place);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const old of before.slice(0, Math.max(0, before.length - limits.orders_kept + 1))) unlinkSync(join(dir, `${old.id}.json`));
  const order: KeptOrder = { id: randomBytes(6).toString('hex'), act: act as DiaryOrderName, ...(of ? { of: of as DiaryFunction } : {}), phone, by, at: now };
  write(join(dir, `${order.id}.json`), order);
  debug.log('phone.diary', 'ordered', { phone, id: order.id, act, by, ...(of ? { of } : {}) });
  return order;
}

/** What the phone has still to do. Given again until it says how it ended: the phone does each once. The app around the page gets
 *  only what the page did not take for a while: the page knows whether something typed would be lost. */
export function waitingOrders(phone: string, place: DiaryPlace = {}, app = false): DiaryOrder[] {
  const now = place.now ?? Date.now(), waiting = ordersOf(phone, place).filter((order) => waits(order, now) && (!app || now - order.at >= limits.page_first_ms));
  for (const order of waiting) if (!order.given) write(join(ordersDir(phone, place), `${order.id}.json`), { ...order, given: now });
  return waiting.map(({ id, act, of }) => ({ id, act, ...(of ? { of } : {}) }));
}

function endOrder(phone: string, row: DiaryRow, place: DiaryPlace): void {
  const order = ordersOf(phone, place).find((one) => one.id === row.id && one.given !== undefined && one.ended === undefined);
  if (!order) return;
  write(join(ordersDir(phone, place), `${order.id}.json`), { ...order, ended: place.now ?? Date.now(), end: String(row.end ?? 'unknown') });
  debug.log('phone.diary', 'order-ended', { phone, id: order.id, act: order.act, end: String(row.end ?? 'unknown') });
}
