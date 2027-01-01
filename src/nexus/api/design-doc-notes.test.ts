import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDesignDocs } from './design-docs.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function setup() {
  const folder = mkdtempSync(join(tmpdir(), 'doc-place-note-')); dirs.push(folder);
  writeFileSync(join(folder, 'plan.md'), 'First.\nTarget sentence.\n');
  const where = { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' as const }) };
  const call = (query: string, init?: RequestInit) => handleDesignDocs(new Request(`http://pc/v1/design/docs?${query}`, init), where);
  const add = (anchor: unknown = { kind: 'quote', quote: 'Target sentence.', before: 'First.\n', after: '\n' }) => call('path=plan.md&action=note', { method: 'POST', body: JSON.stringify({ text: 'Please check', author: 'Alice', anchor }) });
  const list = async () => await (await call('action=notes')).json() as { notes: { id: string; placed: boolean; offset: number | null; anchor: { quote: string } }[] };
  return { folder, call, add, list };
}

test('sentence notes survive edits, repeated listing and lost places', async () => {
  const { folder, add, list } = setup();
  expect((await add()).status).toBe(200);
  expect((await add()).status).toBe(200);
  writeFileSync(join(folder, 'plan.md'), 'Added paragraph.\n\nFirst.\nTarget sentence.\n');
  const first = await list(), second = await list();
  expect(first).toEqual(second);
  expect(first.notes.map(n => [n.placed, n.offset])).toEqual([[true, 25], [true, 25]]);
  expect(new Set(first.notes.map(n => n.id)).size).toBe(2);
  writeFileSync(join(folder, 'plan.md'), 'Added paragraph.\n');
  expect((await list()).notes.map(n => [n.placed, n.anchor.quote])).toEqual([[false, 'Target sentence.'], [false, 'Target sentence.']]);
  const persisted = JSON.parse(readFileSync(join(folder, '.elanous/design/docs.json'), 'utf8'));
  expect(persisted.placeNotes).toHaveLength(2);
  expect(persisted.placeNotes[0]).toMatchObject({ text: 'Please check', author: 'Alice', resolved: false, anchor: { quote: 'Target sentence.' } });
});

test('invalid or ambiguous anchors are refused instead of placed', async () => {
  const { folder, add, call, list } = setup();
  expect((await add({ kind: 'quote', quote: '', before: '', after: '' })).status).toBe(400);
  expect((await add({ kind: 'quote', quote: 'missing', before: '', after: '' })).status).toBe(400);
  expect((await call('path=plan.md&action=note', { method: 'POST', body: '{' })).status).toBe(400);
  writeFileSync(join(folder, 'plan.md'), 'Target sentence.\nTarget sentence.\n');
  expect((await add({ kind: 'quote', quote: 'Target sentence.', before: '', after: '' })).status).toBe(400);
  expect((await list()).notes).toEqual([]);
});

test('a held store lock fails closed and retry preserves both records', async () => {
  const { folder, add, list } = setup();
  expect((await add()).status).toBe(200);
  const lock = join(folder, '.elanous/design/docs-review.lock');
  mkdirSync(lock);
  await expect(add()).rejects.toThrow();
  rmSync(lock, { recursive: true });
  expect((await add()).status).toBe(200);
  expect((await list()).notes).toHaveLength(2);
});
