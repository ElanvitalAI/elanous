import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkOf } from './grid-borrows.js';
import { plainWork } from './grid-work-envelope.js';

test('a question too long to ask leaves its reason in the captain book', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-reader-refusal-'));
  try {
    const c = await chunkOf(root, 'long-question', {
      pieces: 1, hosts: 1, want: 0, keepMost: 20 * 1024 * 1024,
      // source: #61692
      work: () => plainWork({ do: `Make piece 0. ${'x'.repeat(101000)}`, write: ['src/p0.ts'] }),
      see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])),
    });
    const end = await c.run();
    expect(end.said).toBe(1);
    const rows = readFileSync(join(c.w.dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { settled: string; why?: string });
    expect(rows.at(-1)?.settled).toBe('said');
    expect(rows.at(-1)?.why).toContain('question is longer than the limit');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('the next captain consumes an answer to its current kept head', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-reader-return-'));
  try {
    const c = await chunkOf(root, 'answer', { pieces: 1, hosts: 1, want: 0, keepMost: 20 * 1024 * 1024,
      see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])) });
    expect((await c.run()).said).toBe(1);
    const ask = join(c.w.dir, 'ask'), file = readdirSync(ask).find(n => n.endsWith('.json'))!;
    const q = JSON.parse(readFileSync(join(ask, file), 'utf8')) as { envelope: string; head: string; open: { id: string }[] };
    writeFileSync(join(ask, file.replace(/\.json$/u, '.answer.json')), JSON.stringify({ envelope: q.envelope, head: q.head, end: {
      state: 'done', summary: '', sessionId: 'reader-session-1', reply: [`GRID_READ ${q.envelope}`, ...q.open.map(l => `${l.id} yes shown`), 'GRID_END'].join('\n'), answeredBy: [{ provider: 'claude', model: 'test-model' }],
    } }));
    const n = c.w.here.length, end = await c.run();
    expect(end.agreed).toBe(1);
    expect(c.w.here.length).toBe(n);
    const rows = readFileSync(join(c.w.dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.at(-1)).toMatchObject({ settled: 'agreed', head: q.head, reader: ['claude'], models: ['test-model'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
