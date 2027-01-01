import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { hostDispatchLedgerPath } from '../kit/resource-facts/host-spread.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from './runner.js';

test('host-pick runs without shell and refuses paid or malformed probes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-host-pick-'));
  try {
    const graph = join(root, 'graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(graph, `graph_id: host-pick-sim\nversion: 1\nentry_node: pick\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: pick, kind: agent, recipe: 'handler:kit-host-pick', max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: pick, on: outcome, map: { done: done, error: failed } }\n`);
    const execute = (probes: unknown) => runGraph(graph, { madeByUs: true, input: { probes }, deps: { root, runBash: async () => { throw new Error('unexpected shell'); } } });
    const run = await execute([
      { host: 'gcp1', reachable: true, load1: 0, ncpu: 32, paid: false },
      { host: 'mshq', reachable: true, load1: 0, ncpu: 32 },
      { host: 'minim5', reachable: true, load1: 2, ncpu: 16 },
    ]);
    expect(run.path).toEqual(['pick', 'done']);
    // Office hosts are capacity candidates; the lowest load per CPU wins.
    expect(JSON.parse(String(run.nodes[0]?.output)).result.host).toBe('mshq');
    const recorded = readFileSync(hostDispatchLedgerPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ host: 'mshq', purpose: 'graph-host-pick' });
    const paid = await execute([{ host: 'gcp1', reachable: true, load1: 0, ncpu: 32, paid: false }]);
    expect(paid.path).toEqual(['pick', 'failed']);
    const invalid = await execute([{ host: 'minim5', reachable: true, load1: -1, ncpu: 16 }]);
    expect(invalid.path).toEqual(['pick', 'failed']);
    rmSync(hostDispatchLedgerPath(root));
    mkdirSync(hostDispatchLedgerPath(root));
    const blocked = await execute([{ host: 'minim5', reachable: true, load1: 2, ncpu: 16 }]);
    expect(blocked.path).toEqual(['pick', 'failed']);
    expect(String(blocked.nodes[0]?.output)).toContain('host selection could not be recorded');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
