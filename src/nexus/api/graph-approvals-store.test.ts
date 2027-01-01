// The list of waiting approvals is known without reading every run again, and a question never waits for the disk.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { debug } from '../../debug/log.js';
import { createApprovalScanner, waitingRun } from './graph-approvals-scan.js';
import { createApprovalStore } from './graph-approvals-store.js';

const roots: string[] = [], stores: Array<{ stop(): void }> = [];
afterEach(() => { for (const store of stores.splice(0)) store.stop(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const run = (graphId: string, runId: string, status: string, more: object = {}) => ({ graphId, runId, status, startedAt: '2026-12-25T00:00:00Z', path: ['a', 'ask'],
  nodes: [{ nodeId: 'a', ok: true, output: 'said "status": "awaiting-approval"\n{"outcome":"ready"}' }], ...(status === 'awaiting-approval' ? { pending: { nodeId: 'ask', message: 'Go?', since: '2026-12-25T00:00:01Z' } } : {}), ...more });
function put(root: string, state: ReturnType<typeof run>): string {
  const dir = join(root, 'graph-runs', state.graphId), file = join(dir, `${state.runId}.json`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${file}.tmp`, file); // as persistGraphRun does
  return file;
}
function world(): string {
  const root = mkdtempSync(join(tmpdir(), 'approvals-store-'));
  roots.push(root);
  for (const graph of ['one', 'two']) for (let i = 0; i < 20; i++) put(root, run(graph, `r${i}`, i % 2 ? 'done' : 'failed'));
  put(root, run('one', 'waits', 'awaiting-approval'));
  return root;
}
const ids = (scan: { runs: ReadonlyArray<{ graphId: string; runId: string }> }) => scan.runs.map((r) => `${r.graphId}/${r.runId}`).sort();
const until = async <T>(ask: () => T, good: (value: T) => boolean): Promise<T> => { for (const end = Date.now() + 10_000; ;) { const value = ask(); if (good(value) || Date.now() > end) return value; await Bun.sleep(10); } };

test('only new and changed files are read, by the same walker and after a restart', async () => {
  const root = world(), scanner = createApprovalScanner(root);
  expect(await scanner.scan()).toMatchObject({ read: 41, unreadable: 0, runs: [{ graphId: 'one', runId: 'waits', recent: [{ nodeId: 'a', ok: true, outcome: 'ready' }] }] });
  await Bun.sleep(60);
  await scanner.scan();
  expect((await scanner.scan()).read).toBe(0);
  put(root, run('two', 'r3', 'awaiting-approval')); // a finished run started again and asks
  put(root, run('two', 'new', 'awaiting-approval'));
  const next = await scanner.scan();
  expect([next.read, ids(next)]).toEqual([2, ['one/waits', 'two/new', 'two/r3']]);
  put(root, run('one', 'waits', 'done'));
  rmSync(join(root, 'graph-runs', 'two', 'new.json'));
  expect(ids(await scanner.scan())).toEqual(['two/r3']);
  const later = await createApprovalScanner(root).scan();
  expect([later.read, ids(later)]).toEqual([1, ['two/r3']]);
  rmSync(join(root, 'graph-runs', 'two'), { recursive: true });
  expect(ids(await scanner.scan())).toEqual([]);
});

test('a first walk starts from what `graph runs` indexed; a wrong line of an index hides nothing', async () => {
  const root = world(), dir = join(root, 'graph-runs', '.list-index');
  mkdirSync(dir);
  const row = (file: string, off = 0) => { const s = statSync(join(root, 'graph-runs', 'one', file)); return { file, ino: s.ino, size: s.size + off, mtime: s.mtimeMs, row: { status: 'done' } }; };
  writeFileSync(join(dir, 'one'), JSON.stringify({ digest: '', payload: JSON.stringify({ rows: [...Array.from({ length: 20 }, (_, i) => row(`r${i}.json`)), row('waits.json', 1)] }) }));
  const scan = await createApprovalScanner(root).scan();
  expect([scan.read, ids(scan)]).toEqual([21, ['one/waits']]); // 20 of «two» and the one that waits
  writeFileSync(join(root, 'graph-runs', '.approvals-index', 'one'), 'waits.json\tnot-this-file\nr1.json\tcut off');
  expect(ids(await createApprovalScanner(root).scan())).toEqual(['one/waits']);
});

test('a file that cannot be read is counted and asked again; a caller may leave the disk as it is', async () => {
  const root = world(), scanner = createApprovalScanner(root, { keep: false }), file = join(root, 'graph-runs', 'one', 'torn.json');
  writeFileSync(file, '{"status":');
  expect(await scanner.scan()).toMatchObject({ unreadable: 1 });
  expect(existsSync(join(root, 'graph-runs', '.approvals-index'))).toBe(false);
  await Bun.sleep(60);
  put(root, run('one', 'torn', 'awaiting-approval'));
  const next = await scanner.scan();
  expect([next.unreadable, ids(next)]).toEqual([0, ['one/torn', 'one/waits']]);
});

test('the status is the run\'s own, however the file is written', () => {
  const state = run('g', 'r', 'awaiting-approval', { nodes: [{ nodeId: 'a', ok: true, output: '  "status": "done"', inner: { status: 'done' } }] });
  expect(waitingRun(JSON.stringify(state, null, 2), 'g', 'r')?.runId).toBe('r');
  expect(waitingRun(JSON.stringify(state), 'g', 'r')?.runId).toBe('r');
  expect(waitingRun(JSON.stringify({ ...state, pending: { ...state.pending!, decision: 'approved' } }, null, 2), 'g', 'r')).toBeNull();
  expect(waitingRun(JSON.stringify(state), 'g', 'other')).toBeNull();
});

for (const [name, workerUrl] of [['its worker', undefined], ['this thread when the worker cannot start', pathToFileURL(join(tmpdir(), 'no-such-worker.ts'))]] as const) {
  test(`questions are answered at once and share one walk: ${name}`, async () => {
    const root = world(), store = createApprovalStore(root, { restMs: 30, workerUrl }), before = debug.events(1000).filter((e) => e.event === 'worker-failed').length;
    stores.push(store);
    for (let i = 0; i < 50; i++) expect(store.ask()).toEqual({ runs: [], counting: true, unreadable: 0 });
    expect(ids(await until(() => store.ask(), (known) => !known.counting))).toEqual(['one/waits']);
    put(root, run('two', 'late', 'awaiting-approval'));
    expect(ids(await until(() => store.ask(), (known) => known.runs.length === 2))).toEqual(['one/waits', 'two/late']);
    expect(debug.events(1000).filter((e) => e.event === 'worker-failed').length - before).toBe(workerUrl ? 1 : 0);
  }, 30_000);
}

test('nobody asks: the walks stop, the last answer stays, and the next question starts them again', async () => {
  const root = world(), store = createApprovalStore(root, { restMs: 20, idleMs: 100 });
  stores.push(store);
  await until(() => store.ask(), (known) => !known.counting);
  await Bun.sleep(300);
  put(root, run('two', 'late', 'awaiting-approval'));
  await Bun.sleep(200);
  expect(ids(store.ask())).toEqual(['one/waits']);
  expect(ids(await until(() => store.ask(), (known) => known.runs.length === 2))).toEqual(['one/waits', 'two/late']);
}, 30_000);
