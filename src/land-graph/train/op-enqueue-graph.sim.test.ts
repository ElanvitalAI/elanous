// OP-EMERGENCY-ENQUEUE-GRAPH (#47066 r1 should): the real graph through the real runner — the runner finds kit:land-enqueue and walks
// facts → route → enqueue → verify → done (delegated waiver PR: line written and read back) · facts → route → autopsy → refused (review
// FAIL: refusal row) · a hold added while waiting (the enqueue step's recheck) → autopsy. Only the train's facts and the files are fakes.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import { setLandEnqueuePorts } from '../../graph-runner/kit-nodes/land-enqueue.js';
import { classifyOpEnqueue, type OpEnqueueFacts } from './op-enqueue.js';

const root = resolve(import.meta.dir, '../../..');
const graph = join(root, 'graphs/land/op-emergency-enqueue.yaml');
const head = 'cd34'.repeat(10);
const car = { pr: 47001, head, receipt: `47001-${head.slice(0, 12)}-gcp2`, reviewRequired: false };
afterEach(() => setLandEnqueuePorts(null));

function world(verdicts: OpEnqueueFacts[]) {
  const dir = mkdtempSync(join(tmpdir(), 'op-enqueue-graph-'));
  const rows: Record<string, unknown>[] = [];
  let n = 0;
  setLandEnqueuePorts({
    facts: async () => verdicts[Math.min(n++, verdicts.length - 1)]!,
    queueFile: () => join(dir, 'hq-lane.queue'),
    ledger: (r) => { rows.push(r); },
  });
  return { dir, rows, queue: () => { try { return readFileSync(join(dir, 'hq-lane.queue'), 'utf8'); } catch { return ''; } } };
}
const run = (pr: number) => runGraph(graph, { quiet: true, input: { pr, by: 'OP' }, deps: { root,
  toolNode: { runBash: async () => { throw new Error('no shell in this graph'); } } } });

test('delegated-waiver PR: facts → route → enqueue → verify → done · the p0 line reads back', async () => {
  const ok = classifyOpEnqueue({ pr: 47001, resolved: { cars: [car], skipped: [] }, blockers: new Map() });
  const w = world([ok]);
  try {
    const state = await run(47001);
    expect(state.status).toBe('done');
    expect(state.nodes.map(x => x.nodeId)).toEqual(['facts', 'route', 'enqueue', 'verify', 'done']);
    expect(w.queue()).toBe(`47001|p0 op-enqueue head=${head.slice(0, 12)} receipt=${car.receipt} by=OP\n`);
    expect(w.rows.map(r => r.event)).toEqual(['train.op-enqueue']);
  } finally { rmSync(w.dir, { recursive: true, force: true }); }
});

test('review FAIL: facts → route → autopsy → refused · no line · one refusal row', async () => {
  const fail = classifyOpEnqueue({ pr: 47001, resolved: { cars: [], skipped: [{ pr: 47001, why: 'review FAIL — 2 open musts', lane: 'held', reviewFail: true, hold: { head } }] }, blockers: new Map() });
  const w = world([fail]);
  try {
    const state = await run(47001);
    expect(state.status).toBe('failed');
    expect(state.nodes.map(x => x.nodeId)).toEqual(['facts', 'route', 'autopsy', 'refused']);
    expect(w.queue()).toBe('');
    expect(w.rows).toEqual([expect.objectContaining({ event: 'train.op-enqueue-refused', pr: 47001, cause: 'review_fail', stage: 'judge' })]);
  } finally { rmSync(w.dir, { recursive: true, force: true }); }
});

test('a hold added between the judge and the write: the enqueue recheck refuses → autopsy names it', async () => {
  const ok = classifyOpEnqueue({ pr: 47001, resolved: { cars: [car], skipped: [] }, blockers: new Map() });
  const held = classifyOpEnqueue({ pr: 47001, resolved: { cars: [], skipped: [{ pr: 47001, why: 'held: [hold] in PR body', hold: { head } }] }, blockers: new Map() });
  const w = world([ok, held]);
  try {
    const state = await run(47001);
    expect(state.status).toBe('failed');
    expect(state.nodes.map(x => x.nodeId)).toEqual(['facts', 'route', 'enqueue', 'autopsy-enqueue', 'refused']);
    expect(w.queue()).toBe('');
    expect(w.rows).toEqual([expect.objectContaining({ event: 'train.op-enqueue-refused', cause: 'held', stage: 'enqueue' })]);
  } finally { rmSync(w.dir, { recursive: true, force: true }); }
});

test('m3 through the graph on the PRODUCTION ports: only the train reads are fakes — the drop book under the state root is a directory (EISDIR) → autopsy row · no queue write', async () => {
  const { landEnqueuePorts } = await import('../../graph-runner/kit-nodes/land-enqueue.js');
  const { mkdirSync } = await import('node:fs');
  const stateRoot = mkdtempSync(join(tmpdir(), 'op-enqueue-graph-eisdir-'));
  const saved = process.env.LAND_TRAIN_QUEUE;
  delete process.env.LAND_TRAIN_QUEUE; // the production queue path under the state root
  const queue = join(stateRoot, 'land-graph', 'train', 'hq-lane.queue');
  mkdirSync(`${queue}.drops.jsonl`, { recursive: true }); // statSync passes · readFileSync throws EISDIR inside queueDropReader
  const ledgerFile = join(stateRoot, 'land-graph', 'train.jsonl');
  setLandEnqueuePorts(await landEnqueuePorts({
    stateRoot, ledgerFile,
    resolve: async () => ({ cars: [car], skipped: [] }),   // the boarding envelope said «car» (GitHub / git are the boundary)
    blockers: () => new Map(),
    head: () => head,
  }));
  try {
    const state = await run(47001);
    expect(state.status).toBe('failed');
    expect(state.nodes.map(x => x.nodeId)).toEqual(['facts', 'route', 'autopsy', 'refused']);
    const rows = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    expect(rows).toEqual([expect.objectContaining({ event: 'train.op-enqueue-refused', pr: 47001, cause: 'unmeasured', infra: true })]);
    let queued = '';
    try { queued = readFileSync(queue, 'utf8'); } catch { /* never written */ }
    expect(queued).toBe('');
  } finally {
    if (saved === undefined) delete process.env.LAND_TRAIN_QUEUE; else process.env.LAND_TRAIN_QUEUE = saved;
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('the recheck read throws: autopsy-enqueue names unmeasured · infra (not the stale «none»)', async () => {
  const ok = classifyOpEnqueue({ pr: 47001, resolved: { cars: [car], skipped: [] }, blockers: new Map() });
  const dir = mkdtempSync(join(tmpdir(), 'op-enqueue-graph-recheck-'));
  const rows: Record<string, unknown>[] = [];
  let n = 0;
  setLandEnqueuePorts({
    facts: async () => { if (n++ === 0) return ok; throw new Error('snapshot unreadable'); },
    queueFile: () => join(dir, 'hq-lane.queue'),
    ledger: (r) => { rows.push(r); },
  });
  try {
    const state = await run(47001);
    expect(state.nodes.map(x => x.nodeId)).toEqual(['facts', 'route', 'enqueue', 'autopsy-enqueue', 'refused']);
    expect(rows).toEqual([expect.objectContaining({ event: 'train.op-enqueue-refused', cause: 'unmeasured', infra: true, stage: 'enqueue' })]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
