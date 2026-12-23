import { afterEach, expect, spyOn, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AddedLines } from './tail.js';
import { busAck, busId, busPost, ceoDedupeKey, contextBusStreamFile, readBus, readContextBus, type BusPostInput } from './stream.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const NOW = Date.parse('2026-12-24T03:00:00.000Z');
const DAY = 86_400_000;

function bus(rows: Record<string, unknown>[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'bus-index-')); roots.push(root);
  const file = contextBusStreamFile(root); mkdirSync(dirname(file), { recursive: true });
  if (rows.length) writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return { root, file, post: (input: Partial<BusPostInput>, o: { space?: string; now?: number; maxLines?: number } = {}) => busPost(root, { type: 'status', from: 'X', body: 'x', ...input }, { now: NOW, ...o }) };
}
const old = (n: number, space = 'OP') => ({ id: `b-000000${String(n).padStart(4, '0')}-aaaaaa`, at: '2026-12-01T00:00:00.000Z', type: 'status', from: 'X', body: `old ${n}`, refs: [], space });
/** How many stream or ack lines `run` parses. */
function parsedLines(run: () => void): number {
  const parse = spyOn(JSON, 'parse');
  try { run(); return parse.mock.calls.filter(([text]) => /^\{"(id|also)":/.test(String(text))).length; } finally { parse.mockRestore(); }
}

test('a post or an ack parses only what was added since the last one, also in a space over the line cap', () => {
  const b = bus(Array.from({ length: 2_000 }, (_, i) => old(i)));
  b.post({ body: 'first', key: 'k1' }, { maxLines: 100 });
  // The daemon posts the digest of every approved card again on each tick.
  expect(parsedLines(() => { for (let i = 0; i < 50; i++) expect(b.post({ body: 'first', key: 'k1' }, { maxLines: 100 }).kind).toBe('duplicate'); })).toBe(0);
  let id = '';
  expect(parsedLines(() => { const r = b.post({ body: 'second' }, { maxLines: 100 }); id = r.kind === 'posted' ? r.entry.id : ''; })).toBe(1);
  expect(parsedLines(() => { busAck(b.root, id, 'OP', { now: NOW }); })).toBe(0);
});

test('lines written by another process count at once: same key, conflicting decision, order of ids', () => {
  const b = bus(); b.post({ body: 'warm' });
  const later = busId(NOW + 5_000);
  appendFileSync(b.file, `${JSON.stringify({ id: later, at: '2026-12-24T03:00:05.000Z', type: 'decision', from: 'X', body: 'Ship it', refs: ['cell:A'], space: 'OP', dedupeKey: 'k:other' })}\n`);
  expect(b.post({ key: 'other' })).toEqual({ kind: 'duplicate', id: later });
  expect(b.post({ key: 'other' }, { space: 'TC' }).kind).toBe('posted'); // another space is another list
  const r = b.post({ type: 'decision', body: 'Do not ship', refs: ['cell:A'] });
  expect(r.kind === 'posted' && [r.conflict, r.entry.id > later]).toEqual([later, true]);
  const same = b.post({ type: 'decision', body: '  do NOT  ship', refs: ['cell:A'] });
  expect(same.kind === 'posted' && same.conflict).toBe(later); // the same words are no conflict, the older other ones are
});

test('the CEO\'s words from a second surface are added to the first, once', () => {
  const b = bus(); const say = (source: string) => b.post({ type: 'ceo-request', from: 'CEO', body: '배포 멈춰', source });
  const first = say('telegram'); const id = first.kind === 'posted' ? first.entry.id : '';
  expect([say('telegram'), say('web'), say('web')]).toEqual([{ kind: 'duplicate', id }, { kind: 'also', id, source: 'web' }, { kind: 'duplicate', id }]);
  expect(readBus(b.root)[0]!.alsoFrom).toEqual(['web']);
});

test('a line whose writer died just before the newline is known, and the next post does not glue onto it', () => {
  const b = bus(); b.post({ body: 'warm' });
  appendFileSync(b.file, JSON.stringify({ ...old(1), dedupeKey: 'k:torn' }));
  expect(b.post({ key: 'torn' }).kind).toBe('duplicate');
  appendFileSync(b.file, '{"id":"b-half'); expect(b.post({ body: 'after' }).kind).toBe('posted');
  expect(readContextBus(b.root).map((i) => i.body)).toEqual(['warm', 'old 1', 'after']);
});

test('the rollup still folds what every reader has seen, and a post after it knows the new file', () => {
  const b = bus(); const ids: string[] = [];
  for (let i = 0; i < 6; i++) { const r = b.post({ body: `day one ${i}`, key: `d${i}` }, { now: NOW - DAY + i }); if (r.kind === 'posted') ids.push(r.entry.id); }
  b.post({ body: 'not acked' }, { maxLines: 3 }); expect(readBus(b.root)).toHaveLength(7);
  for (const seat of ['OP', 'DIRECTOR', 'CLAUDE-OP']) busAck(b.root, ids[3]!, seat, { now: NOW });
  b.post({ body: 'folds' }, { maxLines: 3 });
  expect(readBus(b.root).map((i) => i.type === 'rollup' ? 'rollup' : i.body)).toEqual(['rollup', 'day one 4', 'day one 5', 'not acked', 'folds']);
  expect([b.post({ key: 'd5' }).kind, b.post({ key: 'd0' }).kind]).toEqual(['duplicate', 'posted']); // a folded row no longer holds its key, as before
});

test('a file replaced by someone else is read again from its start', () => {
  const b = bus([{ ...old(1), dedupeKey: 'k:gone' }, { ...old(2), dedupeKey: 'k:stays' }]); expect(b.post({ key: 'gone' }).kind).toBe('duplicate');
  writeFileSync(`${b.file}.tmp`, `${readFileSync(b.file, 'utf8').split('\n')[1]}\n`); renameSync(`${b.file}.tmp`, b.file);
  expect([b.post({ key: 'stays' }).kind, b.post({ key: 'gone' }).kind]).toEqual(['duplicate', 'posted']);
});

test('new lines that cannot be read are tried once more; then the post fails and nothing is written', () => {
  const b = bus(); const say = () => b.post({ type: 'ceo-request', from: 'CEO', body: '배포 멈춰', source: 'telegram' });
  b.post({ body: 'warm' });
  const read = AddedLines.prototype.read; let failing = 0;
  const spy = spyOn(AddedLines.prototype, 'read').mockImplementation(function (this: AddedLines) {
    if (failing > 0) { failing--; throw new Error('EIO'); }
    return read.call(this);
  });
  try {
    // Another process has written the same words, and this one cannot read them yet.
    const theirs = { id: busId(NOW + 5_000), at: '2026-12-24T03:00:05.000Z', type: 'ceo-request', from: 'CEO', body: '배포 멈춰', refs: [], space: 'OP', source: 'telegram', dedupeKey: ceoDedupeKey('배포 멈춰') };
    appendFileSync(b.file, `${JSON.stringify(theirs)}\n`);
    const before = readFileSync(b.file, 'utf8');
    failing = 4; // twice before the lock, twice under it
    expect(say).toThrow('EIO');
    failing = 4;
    expect(() => busAck(b.root, theirs.id, 'OP', { now: NOW })).toThrow('EIO');
    expect(readFileSync(b.file, 'utf8')).toBe(before);
    failing = 3; // the second try under the lock succeeds
    expect(say()).toEqual({ kind: 'duplicate', id: theirs.id });
  } finally { spy.mockRestore(); }
});
