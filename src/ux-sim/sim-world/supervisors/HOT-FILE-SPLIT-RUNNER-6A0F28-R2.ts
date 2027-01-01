import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onGraphNodeLifecycle, onGraphRunIdleWake, runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-RUNNER-6A0F28-R2',
  title: 'Shell output and lifecycle notifications survive the runner split',
  async run(ctx) {
    const graphId = 'runner-split';
    const nodeId = 'probe';
    const root = join(ctx.universeRoot, graphId);
    mkdirSync(root, { recursive: true });
    const graph = join(root, 'graph.yaml');
    writeFileSync(graph, `graph_id: ${graphId}
version: 1
entry_node: ${nodeId}
terminal_nodes: [done, failed]
nodes:
  - { node_id: ${nodeId}, kind: agent, recipe: 'cmd:probe', max_visits: 1 }
  - { node_id: done, kind: gate, max_visits: 1 }
  - { node_id: failed, kind: gate, max_visits: 1 }
edges:
  - { from: ${nodeId}, on: outcome, map: { ok: done, fail: failed, error: failed } }
`);
    writeFileSync(join(root, 'recipes.yaml'), 'probe: { command: "printf runner-ok" }\n');
    const phases: string[] = [];
    const wakes: string[] = [];
    const unsubscribe = onGraphNodeLifecycle(event => {
      if (event.graphId === graphId && event.runId === 'live' && event.nodeId === nodeId) phases.push(event.phase);
    });
    const off = onGraphRunIdleWake(wake => {
      if (wake.graphId === graphId) wakes.push(`${wake.runId}:${wake.status}`);
    });
    try {
      const dry = await runGraph(graph, { runId: 'preview', dryRun: true, quiet: true, deps: { root } });
      ctx.recorder.event('runner.preview', { dryRun: dry.dryRun, wakes: [...wakes] });
      if (!dry.dryRun || wakes.length) return { ok: false, diff: 'preview must stay silent' };
      const live = await runGraph(graph, { runId: 'live', quiet: true, deps: { root } });
      const observed = { status: live.status, output: live.nodes[0]?.output, phases, wakes };
      ctx.recorder.event('runner.live', observed);
      if (live.status !== 'done' || observed.output !== 'runner-ok' ||
          phases.join() !== 'arrival,start,end,leave' || wakes.join() !== 'live:done') {
        return { ok: false, diff: JSON.stringify(observed) };
      }
      return { ok: true };
    } finally { off(); unsubscribe(); }
  },
}];
