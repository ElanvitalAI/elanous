import { afterEach, expect, spyOn, test } from 'bun:test';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { contextBusStreamFile, watchBus, type BusItem } from './stream.js';
import { StreamTail } from './tail.js';

const roots: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const id = (n: number) => `b-${String(n).padStart(6, '0')}`;
const line = (n: number, space = 'OP') => `${JSON.stringify({ id: id(n), at: '2026-12-24T00:00:00.000Z', type: 'status', from: 'X', body: `line ${n}`, refs: [], space })}\n`;
const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => line(from + i)).join('');

/** The reader with a hand-rung bell, so each step is one known moment. */
function bench(start: string | null = lines(1, 3)) {
  const root = mkdtempSync(join(tmpdir(), 'bus-tail-')); roots.push(root);
  const file = contextBusStreamFile(root); mkdirSync(dirname(file), { recursive: true });
  if (start !== null) writeFileSync(file, start);
  let bell = (_: string | null) => {}; const seen = { parsed: 0, closed: 0, logs: [] as string[] };
  const tail = new StreamTail<{ id: string }>(file, (text) => {
    seen.parsed += text.length;
    return text.split('\n').flatMap((l) => { try { const o = JSON.parse(l); return [{ space: o.space as string, item: { id: o.id as string } }]; } catch { return []; } });
  }, () => {}, { watchDir: (_dir, onFile) => { bell = onFile; return { close: () => { seen.closed++; } }; }, log: (event) => { seen.logs.push(event); } });
  const join1 = (space = 'OP', fromId?: string | null, onItems?: (ids: string[]) => void) => {
    const got: string[] = [];
    stops.push(tail.subscribe(space, (items) => { onItems?.(items.map((i) => i.id)); got.push(...items.map((i) => i.id)); }, fromId));
    return got;
  };
  return { file, tail, seen, join: join1, ring: () => bell('stream.jsonl') };
}

test('one added line is read once for everyone: 30 watchers never re-read the stream', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bus-tail-')); roots.push(root);
  const file = contextBusStreamFile(root); mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines(1, 2_000));
  const got: string[][] = [];
  for (let i = 0; i < 30; i++) { const mine: string[] = []; got.push(mine); stops.push(watchBus(root, (items: BusItem[]) => mine.push(...items.map((x) => x.id)))); }
  const parse = spyOn(JSON, 'parse');
  try {
    appendFileSync(file, line(2_001));
    for (let i = 0; i < 100 && got.some((g) => g.length === 0); i++) await new Promise((r) => setTimeout(r, 50));
    expect(got.every((g) => g.length === 1 && g[0] === id(2_001))).toBe(true);
    // One added line is one parse, whoever watches. The old code parsed the whole stream for each of the 30.
    expect(parse.mock.calls.filter(([text]) => String(text).startsWith('{"id":"b-')).length).toBe(1);
  } finally { parse.mockRestore(); }
});

test('each watcher gets the lines of its own space, once, however often the bell rings', () => {
  const b = bench(); const op = b.join('OP'); const tc = b.join('TC');
  appendFileSync(b.file, line(4) + line(5, 'TC')); b.ring(); b.ring();
  appendFileSync(b.file, line(6)); b.ring();
  expect(op).toEqual([id(4), id(6)]); expect(tc).toEqual([id(5)]);
});

test('a half-written last line waits for its end, then comes once; a line cut inside a Korean letter stays whole', () => {
  const b = bench(); const op = b.join();
  const whole = Buffer.from(line(4).replace('line 4', '한글'), 'utf8'); const cut = whole.indexOf(Buffer.from('글')) + 1;
  appendFileSync(b.file, whole.subarray(0, cut)); b.ring(); expect(op).toEqual([]);
  appendFileSync(b.file, whole.subarray(cut)); b.ring(); b.ring(); expect(op).toEqual([id(4)]);
});

test('a writer that died mid-line loses only its own line', () => {
  const b = bench(); const op = b.join();
  appendFileSync(b.file, '{"id":"b-0000'); b.ring();
  appendFileSync(b.file, `\n${line(5)}`); b.ring();
  expect(op).toEqual([id(5)]);
});

test('the file is replaced (rollup): old lines do not come again and the line added with it is not lost', () => {
  const b = bench(lines(1, 50)); const op = b.join();
  writeFileSync(`${b.file}.tmp`, lines(40, 51)); renameSync(`${b.file}.tmp`, b.file); b.ring();
  appendFileSync(b.file, line(52)); b.ring();
  expect(op).toEqual([id(51), id(52)]);
});

test('the file gets shorter, or is rewritten in place to a longer one: nothing is lost or repeated', () => {
  const b = bench(lines(1, 50)); const op = b.join();
  writeFileSync(b.file, lines(49, 51)); b.ring(); expect(op).toEqual([id(51)]);
  writeFileSync(b.file, lines(20, 90)); b.ring();
  expect(op).toEqual(Array.from({ length: 40 }, (_, i) => id(51 + i)));
});

test('the file goes away and starts anew; and a stream that does not exist yet gives its first line', () => {
  const b = bench(); const op = b.join();
  rmSync(b.file); b.ring(); writeFileSync(b.file, line(4)); b.ring(); expect(op).toEqual([id(4)]);
  const c = bench(null); const first = c.join(); expect(existsSync(c.file)).toBe(false);
  writeFileSync(c.file, line(1)); c.ring(); expect(first).toEqual([id(1)]);
});

test('after a restart a watcher goes on from the id it had; a late one starts from now or reads all', () => {
  const b = bench(lines(1, 5)); const early = b.join();
  const resumed = b.join('OP', id(3)); expect(resumed).toEqual([id(4), id(5)]);
  appendFileSync(b.file, line(6)); // nobody rang yet: joining now must not swallow it for the others
  const late = b.join(); const all = b.join('OP', null);
  appendFileSync(b.file, line(7)); b.ring();
  expect(early).toEqual([id(6), id(7)]); expect(resumed).toEqual([id(4), id(5), id(6), id(7)]);
  expect(late).toEqual([id(7)]); expect(all).toEqual([1, 2, 3, 4, 5, 6, 7].map(id));
});

test('one watcher that fails catches up alone; the others are not delayed and get nothing twice', () => {
  const b = bench(); let broken = true;
  const bad = b.join('OP', undefined, () => { if (broken) throw new Error('full'); }); const good = b.join();
  appendFileSync(b.file, line(4)); b.ring(); expect(good).toEqual([id(4)]); expect(bad).toEqual([]);
  broken = false; appendFileSync(b.file, line(5)); b.ring();
  expect(bad).toEqual([id(4), id(5)]); expect(good).toEqual([id(4), id(5)]);
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a failed read loses nothing and is tried again without a new line', async () => {
  const b = bench(); const op = b.join();
  chmodSync(b.file, 0o200); appendFileSync(b.file, line(4)); b.ring(); expect(op).toEqual([]); expect(b.seen.logs).toEqual(['bus.read-failed']);
  chmodSync(b.file, 0o600);
  for (let i = 0; i < 60 && op.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
  expect(op).toEqual([id(4)]);
});

test('the watch is closed when the last watcher leaves, not before', () => {
  const b = bench(); b.join(); b.join();
  stops.shift()!(); expect(b.seen.closed).toBe(0);
  stops.shift()!(); expect(b.seen.closed).toBe(1);
});
