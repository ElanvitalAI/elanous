// LEDGER-KIND-READER — only the wanted rows, the same rows as the full reader, across appends, long rows, half rows and rewrites.
import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readResourceLedgerKinds, resetLedgerKindCache } from './kind-reader.js';
import { readResourceLedger } from './resource-ledger.js';

const at = '2026-12-23T00:00:00.000Z';
const other = (i: number, pad = '') => `${JSON.stringify({ event: 'lease-heartbeat', at, id: `lease-${i}${pad}`, heartbeatAt: at })}\n`;
const clear = (id: string, why = 'test') => `${JSON.stringify({ event: 'llm-override', at, by: 'OP', op: 'clear', id, why })}\n`;
const dirs: string[] = [];
afterEach(() => { resetLedgerKindCache(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const ledger = (body: string): string => { const d = mkdtempSync(join(tmpdir(), 'ledger-kinds-')); dirs.push(d); const p = join(d, 'events.jsonl'); writeFileSync(p, body); return p; };
const read = (path: string) => readResourceLedgerKinds(['llm-override', 'llm-state'], path);
const full = (path: string) => readResourceLedger(path).filter(e => e.event === 'llm-override' || e.event === 'llm-state');

test('the same rows as the full reader · a row of another kind that only quotes the name is not one of them', () => {
  const path = ledger(other(1) + clear('a') + other(2) + `${JSON.stringify({ event: 'lease-heartbeat', at, id: 'llm-override', heartbeatAt: at })}\n` + clear('b', '한글 이유'));
  expect(read(path)).toEqual(full(path) as never);
  expect(read(path).map(e => (e as { id: string }).id)).toEqual(['a', 'b']);
});

test('appended rows are added · nothing new gives the same rows back', () => {
  const path = ledger(clear('a'));
  const first = read(path);
  appendFileSync(path, other(1));
  expect(read(path)).toBe(first);
  appendFileSync(path, clear('b'));
  expect(read(path)).toEqual(full(path) as never);
  expect(first).toHaveLength(1);
});

test('a half-written last row waits for its end · a finished last row without a newline counts', () => {
  const row = clear('b');
  const path = ledger(clear('a') + row.slice(0, 30));
  expect(read(path)).toHaveLength(1);
  appendFileSync(path, row.slice(30, -1));
  expect(read(path)).toHaveLength(2);
  appendFileSync(path, `\n${clear('c')}`);
  expect(read(path).map(e => (e as { id: string }).id)).toEqual(['a', 'b', 'c']);
});

test('rows are found across block borders and in a row longer than a block', () => {
  const pad = 'x'.repeat(5 * 1024 * 1024);
  const path = ledger(clear('a') + other(1, pad) + other(2, pad) + clear('b') + other(3, pad) + clear('c'));
  expect(read(path).map(e => (e as { id: string }).id)).toEqual(['a', 'b', 'c']);
});

test('a rewritten or shorter file is read again from its head', () => {
  const path = ledger(clear('a') + clear('b'));
  expect(read(path)).toHaveLength(2);
  writeFileSync(path, clear('z') + clear('y') + clear('x'));
  expect(read(path).map(e => (e as { id: string }).id)).toEqual(['z', 'y', 'x']);
  writeFileSync(path, clear('q'));
  expect(read(path).map(e => (e as { id: string }).id)).toEqual(['q']);
});

test('a bad row of a wanted kind throws as in the full reader · a missing file throws', () => {
  const path = ledger(clear('a') + `${JSON.stringify({ event: 'llm-override', at, by: 'nobody' })}\n`);
  expect(() => read(path)).toThrow();
  expect(() => full(path)).toThrow();
  expect(() => read(`${path}.none`)).toThrow();
});

test('a broken row of another kind is not judged, even when it quotes a wanted kind', () => {
  const path = ledger(clear('a') + `${JSON.stringify({ event: 'lease-heartbeat', id: 'llm-override' })}\n` + '{"event":"lease-heartbeat","id":"llm-state"\n' + clear('b'));
  expect(read(path).map(e => (e as { id: string }).id)).toEqual(['a', 'b']);
  appendFileSync(path, '{"event":"llm-override","at":\n');
  expect(() => read(path)).toThrow();
});

test('a finished last row without a newline that is invalid throws', () => {
  const path = ledger(clear('a') + JSON.stringify({ event: 'llm-override', at, by: 'nobody' }));
  expect(() => read(path)).toThrow();
});

test('a kind written with an escape is read as the full reader reads it', () => {
  const path = ledger(clear('a') + clear('b').replace('llm-override', 'llm\\u002doverride'));
  expect(read(path)).toEqual(full(path) as never);
  expect(read(path)).toHaveLength(2);
});

test('an edit in the middle that keeps the size, the head and the tail is seen', () => {
  const body = [clear('a'), other(1, 'x'.repeat(400)), clear('m'), other(2, 'x'.repeat(400)), clear('z')];
  const path = ledger(body.join(''));
  expect(read(path)).toHaveLength(3);
  const later = statSync(path).mtimeMs / 1_000 + 5;
  writeFileSync(path, body.map((line, i) => i === 2 ? clear('n') : line).join(''));
  utimesSync(path, later, later);
  expect(read(path).map(e => (e as { id: string }).id)).toEqual(['a', 'n', 'z']);
});

const lastOfId = { name: 'last-of-id', key: (row: import('./resource-ledger.js').ResourceLedgerEvent) => row.event === 'llm-override' && row.id !== 'skip' ? row.id : null };
const readLast = (path: string) => readResourceLedgerKinds(['llm-override'], path, lastOfId).map(e => `${e.id}:${e.why}`);

test('only the last row of each key: the same as from all rows, across appends, a rewrite and a shorter file; the full list beside it stays whole', () => {
  const path = ledger(clear('a', '1') + clear('skip') + clear('b', '1') + clear('a', '2'));
  expect(readLast(path)).toEqual(['b:1', 'a:2']);
  appendFileSync(path, clear('skip') + clear('b', '3')); expect(readLast(path)).toEqual(['a:2', 'b:3']);
  expect(readResourceLedgerKinds(['llm-override'], path)).toHaveLength(6);
  writeFileSync(path, clear('z', '1') + clear('z', '2') + clear('y', '1') + clear('x', '1') + clear('w', '1') + clear('v', '1') + clear('u', '1')); expect(readLast(path)).toEqual(['z:2', 'y:1', 'x:1', 'w:1', 'v:1', 'u:1']);
  writeFileSync(path, clear('q', '9')); expect(readLast(path)).toEqual(['q:9']);
});
