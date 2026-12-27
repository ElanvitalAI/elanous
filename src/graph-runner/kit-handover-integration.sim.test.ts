import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from './runner.js';

// Registered simulation handlers do not implement operational lock/lease semantics.
test('five simulated kit nodes run without shell and persist their receipts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-handover-'));
  try {
    const graph = join(root, 'graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(graph, `graph_id: kit-handover-sim
version: 1
entry_node: route
terminal_nodes: [done, failed]
nodes:
  - { node_id: route, kind: agent, recipe: 'handler:kit-mail-route', max_visits: 1 }
  - { node_id: pick, kind: agent, recipe: 'handler:kit-host-pick', max_visits: 1 }
  - { node_id: reap, kind: agent, recipe: 'handler:kit-reap-simulation', max_visits: 1 }
  - { node_id: lock, kind: agent, recipe: 'handler:kit-trigger-lock-simulation', max_visits: 1 }
  - { node_id: lease, kind: agent, recipe: 'handler:kit-secret-lease-simulation', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: route, on: outcome, map: { done: pick, error: failed } }
  - { from: pick, on: outcome, map: { done: reap, error: failed } }
  - { from: reap, on: outcome, map: { done: lock, error: failed } }
  - { from: lock, on: outcome, map: { done: lease, error: failed } }
  - { from: lease, on: outcome, map: { done: done, error: failed } }
`);
    const state = await runGraph(graph, { madeByUs: true, input: {
      body: 'synthetic ordinary message',
      probes: [{ host: 'minim5', reachable: true, load1: 2, ncpu: 16 }],
      syntheticLock: { occupied: false }, syntheticLease: { ttlSeconds: 60, ignoredSecret: 'FAKE-SECRET-DO-NOT-EMIT' },
      syntheticProcesses: [{ pid: 42, ppid: 1, pgid: 42, ageMs: 7200000, cpu: 0, command: 'bun --test-state-dir /tmp/test' }],
    }, deps: { root, runBash: async () => { throw new Error('unexpected shell'); },
    } });
    expect(state.status).toBe('done');
    expect(state.path).toEqual(['route', 'pick', 'reap', 'lock', 'lease', 'done']);
    const saved = JSON.parse(readFileSync(state.statePath, 'utf8'));
    expect(saved.runId).toBe(state.runId);
    // Graph inputs are persisted by the runner; only synthetic data may be passed.
    expect(JSON.stringify(saved.nodes)).not.toContain('FAKE-SECRET-DO-NOT-EMIT');
    expect(saved.nodes.slice(0, 5).map((node: { nodeId: string; ok: boolean }) => [node.nodeId, node.ok]))
      .toEqual([['route', true], ['pick', true], ['reap', true], ['lock', true], ['lease', true]]);
    const receipts = saved.nodes.slice(0, 5).map((node: { output: string }) => JSON.parse(node.output));
    expect(receipts[0]).toMatchObject({ outcome: 'done', result: { bypass: false }, evidence: { policy: 'mail-route' } });
    expect(receipts[1]).toMatchObject({ outcome: 'done', result: { host: 'minim5' }, evidence: { policy: 'host-pick' } });
    expect(receipts[2]).toMatchObject({ outcome: 'done', result: { simulation: true, candidates: [{ pid: 42 }] }, evidence: { executed: false } });
    expect(receipts[3]).toMatchObject({ outcome: 'done', result: { simulation: true, available: true }, evidence: { policy: 'trigger-lock-simulation', executed: false } });
    expect(receipts[4]).toMatchObject({ outcome: 'done', result: { simulation: true, ttlSeconds: 60 }, evidence: { policy: 'secret-lease-simulation', executed: false } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
