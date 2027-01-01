import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, recordFailure, type Failure } from './index.js';
import { inboxSnapshot } from './snapshot.js';
import { findInboxRow, inboxFile, readInbox, trimInbox } from './working-file.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
/** `cases` cases, each changed `times` times, the changes of all cases mixed as in the real file. */
function inbox(cases: number, times: number, pad = ''): string {
  const root = mkdtempSync(join(tmpdir(), 'inbox-trim-')); roots.push(root);
  const lines: string[] = [];
  for (let t = 1; t <= times; t++) for (let c = 0; c < cases; c++) {
    const id = 'CASE-' + (c * 7) % cases;
    lines.push(JSON.stringify({ id, kind: 'loop', ref: 'x', by: 'T', line: `case ${id}`, submitted: c, count: t, status: 'open', evidence: `${pad}seen-${t}` }));
  }
  writeFileSync(inboxFile(root), lines.join('\n') + '\n');
  return root;
}
const earlier = (root: string) => readdirSync(join(root, 'failure-inbox-earlier'));

test('a trim leaves the newest row of each case, in the same order, and keeps every older row beside it', () => {
  const root = inbox(40, 5), before = failures(root), whole = readFileSync(inboxFile(root), 'utf8');
  expect(before).toHaveLength(40);
  expect(trimInbox(root, readInbox(root), 1)).toBe(true);
  expect(JSON.stringify(failures(root))).toBe(JSON.stringify(before));
  expect(readInbox(root).count).toBe(40);
  expect(earlier(root)).toHaveLength(1);
  expect(readFileSync(join(root, 'failure-inbox-earlier', earlier(root)[0]!), 'utf8')).toBe(whole);
  expect(findInboxRow(root, r => r.id === 'CASE-7' && r.evidence === 'seen-2')?.count).toBe(2);
  expect(findInboxRow(root, r => r.evidence === 'never')).toBeUndefined();
});

test('a small file, and one without replaced rows, stay as they are', () => {
  const small = inbox(9, 5), whole = readFileSync(inboxFile(small), 'utf8');
  expect(trimInbox(small, readInbox(small))).toBe(false);
  expect(readFileSync(inboxFile(small), 'utf8')).toBe(whole);
  const single = inbox(9, 1);
  expect(trimInbox(single, readInbox(single), 1)).toBe(false);
});

test('a row that somebody added after the read is not lost', () => {
  const root = inbox(9, 5), read = readInbox(root);
  appendFileSync(inboxFile(root), JSON.stringify({ ...read.rows[0]!, count: 99 }) + '\n');
  expect(trimInbox(root, read, 1)).toBe(false);
  expect(failures(root)[0]!.count).toBe(99);
  expect(readdirSync(root).filter(f => f.endsWith('.next'))).toEqual([]);
});

test('the next write of a case trims a grown file, and a round that has it open goes on with the new one', () => {
  const root = inbox(100, 6, 'x'.repeat(10_000)), open = inboxSnapshot(root), size = statSync(inboxFile(root)).size;
  const id = recordFailure('a new failure of the loop', { kind: 'loop', ref: 'y', by: 'T' }, root, Date.now());
  expect(statSync(inboxFile(root)).size).toBeLessThan(size / 5);
  open.refresh();
  expect(open.rows.has(id)).toBe(true);
  expect(open.rows.size).toBe(101);
  open.edit((rows: Failure[], save) => save({ ...rows.find(r => r.id === 'CASE-3')!, count: 7 }));
  expect(failures(root).find(r => r.id === 'CASE-3')!.count).toBe(7);
  expect(JSON.stringify([...open.rows.keys()])).toBe(JSON.stringify(failures(root).map(r => r.id)));
});
