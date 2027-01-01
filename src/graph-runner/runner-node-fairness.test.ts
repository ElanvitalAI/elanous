import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from './runner.js';

const graph = `graph_id: node-fairness-test
version: 1
entry_node: first
terminal_nodes: [done, failed]
nodes:
  - { node_id: first, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: second, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: first, to: second }
  - { from: second, to: done }
`;

test('a graph gives other event-loop work a turn between immediately resolved nodes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-node-fairness-'));
  try {
    const path = join(root, 'graph.yaml');
    writeFileSync(path, graph);
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    let visits = 0, otherWorkRan = false, observedBeforeSecond = false;
    const result = await runGraph(path, { quiet: true, deps: { root, beforeNode: () => {
      visits++;
      if (visits === 1) setImmediate(() => { otherWorkRan = true; });
      if (visits === 2) observedBeforeSecond = otherWorkRan;
    } } });
    expect(result.status).toBe('done');
    expect(result.path).toEqual(['first', 'second', 'done']);
    expect(observedBeforeSecond).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an abort delivered between nodes stops before the next node', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-node-abort-'));
  try {
    const path = join(root, 'graph.yaml');
    writeFileSync(path, graph);
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const controller = new AbortController();
    let visits = 0;
    const result = await runGraph(path, { quiet: true, signal: controller.signal, deps: { root, beforeNode: () => {
      if (++visits === 1) setImmediate(() => controller.abort());
    } } });
    expect(result.status).toBe('failed');
    expect(result.reason).toBe('cancelled');
    expect(result.path).toEqual(['first']);
    expect(visits).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an already aborted run refuses before yielding or entering its first node', async () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-pre-aborted-'));
  try {
    const path = join(root, 'graph.yaml');
    writeFileSync(path, graph);
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const controller = new AbortController();
    controller.abort();
    let yielded = false;
    setImmediate(() => { yielded = true; });
    let visits = 0;
    const result = await runGraph(path, { quiet: true, signal: controller.signal, deps: { root, beforeNode: () => { visits++; } } });
    expect(result.status).toBe('failed');
    expect(result.reason).toBe('cancelled');
    expect(result.path).toEqual([]);
    expect(visits).toBe(0);
    expect(yielded).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
