import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runUnionDocument } from './document.js';
import { documentFor } from './from-question.js';
import { parseUnionSpec } from './schema.js';
import { listRuns, openRun, startRun } from './run-book.js';

const document = `apiVersion: elanous/v1\nkind: Union\nmetadata: { name: shared-door }\nspec:\n  goal: deliver\n  bodies: { maker: { needs: { verbs: [make] } } }\n  topology: { pattern: sequential, stages: [{ name: first, body: maker }, { name: second, body: maker }] }\n  budgets: { wall: 1m, gbHours: 1, members: 1, pace: { maxShare: 1 } }\n  failure: { retry: 0, ladderUp: 0 }`;
test('the unfinished run retains the first completed member call', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-book-'));
  try {
    const controller = new AbortController();
    let observe!: () => void;
    const entered = new Promise<void>(resolve => { observe = resolve; });
    let count = 0;
    const running = runUnionDocument(document, { now: Date.now, signal: controller.signal, record() {}, async launch() {
      if (++count === 1) return { ok: true, output: 'first words' };
      observe(); return await new Promise(resolve => controller.signal.addEventListener('abort', () => resolve({ ok: false, output: '' }), { once: true }));
    } }, root);
    await entered;
    const dir = join(root, 'union-runs');
    const saved = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]!), 'utf8'));
    expect(saved.status).toBe('broken off');
    expect(saved.record.attempts[0].words).toBe('first words');
    controller.abort(); await running;
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('explicit run id and legacy book root preserve unfinished progress together', async () => {
  const root = mkdtempSync(join(tmpdir(), 'union-book-combined-'));
  const other = mkdtempSync(join(tmpdir(), 'union-book-unused-'));
  const id = '11111111-1111-4111-8111-111111111111';
  try {
    const snapshots: string[] = [];
    const result = await runUnionDocument(document, {
      book: { root: other, id }, now: Date.now, record() {},
      progress() { snapshots.push(openRun(root, id).record?.attempts[0]?.words ?? 'missing'); },
      async launch() { return { ok: true, output: 'completed words' }; },
    }, root);
    expect(result.runId).toBe(id);
    expect(snapshots).toContain('completed words');
    expect(openRun(root, id).status).toBe('done');
    expect(openRun(root, id).header).toBe('Last 100 runs are retained.');
    expect(listRuns(other)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
});

test('run book isolates roots, redacts, and keeps 100 newest files', () => {
  const root = mkdtempSync(join(tmpdir(), 'union-book-')), other = mkdtempSync(join(tmpdir(), 'union-book-other-'));
  try {
    const spec = parseUnionSpec(documentFor({ way: 'group-chat', question: 'Question?', sides: ['a', 'b'] }));
    if (Array.isArray(spec)) throw new Error('invalid fixture');
    const first = startRun(root, spec);
    first.member('a', 'key sk-proj-abcdefghijklmnopqrstuvwxyz123456');
    expect(openRun(root, first.id).status).toBe('broken off');
    expect(readFileSync(join(root, 'union-runs', `${first.id}.json`), 'utf8')).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
    expect(listRuns(other)).toEqual([]);
    expect(() => openRun(other, first.id)).toThrow();
    for (let i = 0; i < 100; i++) startRun(root, spec);
    expect(listRuns(root)).toHaveLength(100);
    expect(() => openRun(root, '../outside')).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
});
