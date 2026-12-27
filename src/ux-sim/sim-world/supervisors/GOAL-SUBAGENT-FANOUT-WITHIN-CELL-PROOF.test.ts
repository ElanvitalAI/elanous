import { runGraph } from '../../../graph-runner/runner.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SUBAGENT-FANOUT-WITHIN-CELL-PROOF.js';
import { createSimWorldRecorder } from '../recorder.js';
for (const scene of simWorldScenarios) test(scene.title, async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-fanout-proof-'));
  try {
    expect(await scene.run({ universeRoot: root, world: 'supervisors', scenarioId: scene.id, engine: 'graph', seed: 1,
      random: () => 0.5, device() { throw new Error('No device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'graph', seed: 1 }),
    })).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('graph runner resolves the live cell capability without injected registry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-graph-proof-'));
  try {
    const graph = join(root, 'graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}');
    writeFileSync(graph, `graph_id: cell-live-door\nversion: 1\nentry_node: cell\nterminal_nodes: [failed]\nnodes:\n`
      + `  - { node_id: cell, kind: capability, recipe: none, requires: 'subagent.cell-fanout@1', max_visits: 1, input: ${JSON.stringify({ goal: 'Change', files: ['a.ts'], tests: ['a.test.ts'], workdir: root })} }\n`
      + '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: cell, on: outcome, map: { blocked: failed } }\n');
    const run = await runGraph(graph, { quiet: true, deps: { root: join(root, 'state') } });
    const output = JSON.parse(String(run.nodes.find(n => n.nodeId === 'cell')!.output));
    expect(output).toMatchObject({ evidence: { handler: 'subagent-cell-fanout' } });
    expect(output.result.status).toBe('blocked');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
