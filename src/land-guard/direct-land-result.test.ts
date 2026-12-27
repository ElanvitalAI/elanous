// DIRECT-LAND-GRAPH-UNIFY: a direct-land graph run folds back into the old land command's {rc, text}.
import { expect, test } from 'bun:test';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { landReguardMax } from './direct-land-git.js';
import { directLandResult } from './direct-land-result.js';

test('done → rc 0 with every node output · the stopping node gives rc and its line · denied → 2 · timeout → 124 · spawn error → 127 · bad input → 1', () => {
  expect(directLandResult([{ nodeId: 'batch-receipt', outcome: 'ok', rc: 0, stdout: 'OK batch-preflight receipt=r.json\n' }, { nodeId: 'merge', outcome: 'ok', rc: 0, stdout: '' }], 'done'))
    .toEqual({ rc: 0, text: 'OK batch-preflight receipt=r.json\n' });
  expect(directLandResult([{ nodeId: 'merge', outcome: 'partial', rc: 76, stderr: 'reguard: REGUARD …\n' }, { nodeId: 'tsc-preflight', outcome: 'fail', rc: 10, stdout: 'STOP tsc-preflight rc=1 (x)\n' }, { nodeId: 'incident', builtin: 'incident', outcome: 'ok', rc: 0 }], 'failed'))
    .toEqual({ rc: 10, text: 'reguard: REGUARD …\nSTOP tsc-preflight rc=1 (x)\n', stoppedAt: 'tsc-preflight' });
  expect(directLandResult([{ nodeId: 'name-diff-base', outcome: 'denied', rc: null, why: 'graph direct-land runs only for OP' }], 'failed').rc).toBe(2);
  expect(directLandResult([{ nodeId: 'isolation', outcome: 'fail', rc: null, timedOut: true }], 'failed').rc).toBe(124);
  expect(directLandResult([{ nodeId: 'isolation', outcome: 'fail', rc: null, stderr: 'Error: ENOENT posix_spawn' }], 'failed').rc).toBe(127);
  expect(directLandResult([{ nodeId: 'merge', outcome: 'fail', rc: 75, why: 'HOLD lock land-merge held by run x after 600000 ms — requeue' }], 'failed'))
    .toEqual({ rc: 75, text: 'HOLD lock land-merge held by run x after 600000 ms — requeue\n', stoppedAt: 'merge' });
  expect(directLandResult([{ nodeId: 'name-diff-base', outcome: 'fail', rc: null, why: 'input pr does not match pr' }], 'failed'))
    .toEqual({ rc: 1, text: 'STOP name-diff-base: input pr does not match pr\n', stoppedAt: 'name-diff-base' });
});

test('the reguard loop fits the graph: every node from fetch-main to merge has max_visits > land.reguard_max (a reguard never hits budget-exceeded)', () => {
  const repo = resolve(import.meta.dir, '../..');
  const doc = readGraphFile(join(repo, 'graphs/ops/direct-land.yaml')) as { nodes: Array<{ node_id: string; max_visits: number }>; edges: Array<{ from: string; map: Record<string, string> }> };
  const max = landReguardMax(repo);
  expect(max).toBe(2); // the shipped land.reguard_max
  // the loop = the nodes reachable from the partial edge's target back to its source
  const back = doc.edges.find(e => e.map.partial && doc.edges.some(x => x.from === e.map.partial) && e.from !== 'batch-receipt')!;
  const loop: string[] = []; let cur = back.map.partial!;
  while (cur !== back.from) { loop.push(cur); const e = doc.edges.find(x => x.from === cur)!; cur = e.map.ok!; }
  loop.push(back.from);
  expect(loop[0]).toBe('fetch-main');
  for (const id of loop) expect(doc.nodes.find(n => n.node_id === id)!.max_visits).toBeGreaterThan(max);
});
