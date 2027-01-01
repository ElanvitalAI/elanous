// The rows the phone app itself writes, as its own test made them (apps/ios … phone-diary-rows.json is the same file).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import rows from './app-rows.json';
import { sayLine } from './say.js';
import { giveOrder, readRows, takeRows, waitingOrders } from './store.js';
import { phoneLogs, phoneStatus } from '../cli/phone-diary.js';
import { oneEnd, type TimelineDeps } from './timeline.js';
import { diaryRow } from './words.js';

const PHONE = '0a1b2c3d', NOW = Date.UTC(2026, 11, 30, 3), BOOK = 'aaaaaaaaaaaa', PAGE = 'bbbbbbbbbbbb';
const inPlace = (run: (dir: string) => void): void => { const dir = mkdtempSync(join(tmpdir(), 'app-rows-')); try { run(dir); } finally { rmSync(dir, { recursive: true, force: true }); } };

test('every row of the app is in the list, with each of its values', () => {
  expect(rows).toHaveLength(36);
  for (const row of rows) expect(diaryRow(row) as unknown).toEqual(row);
  for (const { what, book: _b, n: _n, at: _a, id: _i, ...values } of rows) expect(sayLine({ what, values: values as unknown as Record<string, string | number | boolean> })).not.toMatch(/undefined|[a-z]{4}/);
});

test('the app and its page end together: one line, with the work the page knew of', () => inPlace((dir) => {
  const app = { book: BOOK, n: 1, at: NOW, what: 'app.cut', of: 'app', front: true, ms: 9_000 }, page = { book: PAGE, n: 2, at: NOW + 4_000, what: 'app.cut', during: 'draw', front: true, ms: 20_000 };
  const alone = { book: PAGE, n: 3, at: NOW + 900_000, what: 'app.cut', during: 'chat', front: true, ms: 5_000 };
  takeRows(PHONE, [app, page, alone], NOW + 900_000, { dir, now: NOW + 900_000 });
  const ends = oneEnd(readRows(PHONE, NOW - 1_000, { dir }));
  expect(ends.map(({ of, during }) => [of, during])).toEqual([['app', 'draw'], [undefined, 'chat']]);
}));

test('a page that starts after a lost line says that the line is there', () => inPlace((dir) => {
  const now = Date.now(), deps = { dir, phones: () => [{ id: PHONE, name: 'Phone' }], logs: join(dir, 'none.db'), notices: join(dir, 'none.db') } as unknown as TimelineDeps;
  takeRows(PHONE, [{ book: BOOK, n: 1, at: now - 9_000, what: 'line.lost', why: 'no-answer', net: 'wifi' }, { book: BOOK, n: 2, at: now - 8_000, what: 'app.start', build: '12' }], now, { dir, now });
  expect(phoneStatus({}, deps).text).toContain('연결 끊김');
  takeRows(PHONE, [{ book: PAGE, n: 1, at: now - 5_000, what: 'app.start' }], now, { dir, now });
  expect(phoneStatus({}, deps).text).toContain('연결 됨');
}));

test('an order the page did not take goes to the app, and a state without a screen keeps the last screen', () => inPlace((dir) => {
  const now = Date.now(), order = giveOrder(PHONE, 'reload', undefined, 'this-computer', { dir, now });
  expect(waitingOrders(PHONE, { dir, now: now + 30_000 }, true)).toEqual([]);
  expect(waitingOrders(PHONE, { dir, now: now + 30_000 })).toHaveLength(1);
  expect(waitingOrders(PHONE, { dir, now: now + 100_000 }, true)).toEqual([{ id: order.id, act: 'reload' }]);
  takeRows(PHONE, [{ book: PAGE, n: 1, at: now - 5_000, what: 'screen', to: 'chat' }, { book: BOOK, n: 1, at: now - 4_000, what: 'app.start', build: '12' },
    { book: BOOK, n: 2, at: now - 3_000, what: 'error', of: 'load', kind: 'NetworkError', code: -1004 }, { book: BOOK, n: 3, at: now - 2_000, what: 'state', front: true, line: false, net: 'cell', build: '12' }], now, { dir, now });
  const deps = { dir, phones: () => [{ id: PHONE, name: 'Phone' }], logs: join(dir, 'none.db'), notices: join(dir, 'none.db') } as unknown as TimelineDeps;
  const status = phoneStatus({}, deps).text;
  expect(status).toContain('앱 12'); expect(status).toContain('화면 채팅'); expect(status).toContain('번호 -1004');
  expect(phoneLogs({ since: '5m' }, deps).text).toContain('앱 화면이 켜짐');
}));

test('a row written late with its earlier time does not push out the rows before it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'diary-late-')), now = NOW;
  try {
    const row = (n: number, ago: number, book = BOOK) => ({ book, n, at: now - ago, what: 'screen', to: 'chat' });
    const batch = [row(3, 9_000), row(1, 8_000), row(2, 5_000, PAGE), row(2, 4_000), row(1, 3_000, PAGE)];
    expect(takeRows(PHONE, batch, now, { dir, now })).toEqual({ kept: 5, again: 0, refused: 0 });
    expect(readRows(PHONE, 0, { dir }).map((one) => now - one.at)).toEqual([9_000, 8_000, 5_000, 4_000, 3_000]);
    expect(takeRows(PHONE, [...batch, 'no row'], now, { dir, now })).toEqual({ kept: 0, again: 5, refused: 1 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a row that comes one sending later is taken too, once; a very long gap is remembered only at its end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'diary-gap-')), now = NOW, row = (n: number) => ({ book: BOOK, n, at: now - 1_000, what: 'screen', to: 'chat' });
  const send = (...numbers: number[]) => { const { kept, again } = takeRows(PHONE, numbers.map(row), now, { dir, now }); return [kept, again]; };
  try {
    expect(send(1, 5)).toEqual([2, 0]); expect(send(3, 5)).toEqual([1, 1]); expect(send(2, 3, 4)).toEqual([2, 1]); expect(send(1, 2, 3, 4, 5)).toEqual([0, 5]);
    expect(send(100_000)).toEqual([1, 0]); expect(send(6, 99_999, 99_700, 99_699)).toEqual([2, 2]);
    expect(send(100_001)).toEqual([1, 0]); expect(readRows(PHONE, 0, { dir }).length).toBe(9);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
