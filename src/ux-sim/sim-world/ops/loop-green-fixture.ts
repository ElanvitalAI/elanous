import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';

/** A real, harmless graph run; its persisted state is the receipt used by the close command. */
export async function greenLoopReceipt(root: string, graphId: string, runId: string): Promise<string> {
  const graph = join(root, `${graphId}.yaml`);
  writeFileSync(join(root, 'recipes.yaml'), 'tick:\n  command: "exit 0"\n');
  writeFileSync(graph, `graph_id: ${graphId}\nversion: 1\nentry_node: tick\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: tick, kind: agent, recipe: 'cmd:tick', max_visits: 1 }\n  - { node_id: done, kind: gate, max_visits: 1 }\n  - { node_id: failed, kind: gate, max_visits: 1 }\nedges:\n  - from: tick\n    on: outcome\n    map: { ok: done, fail: failed }\n`);
  const run = await runGraph(graph, { runId, quiet: true, deps: { root } });
  if (run.status !== 'done') throw Error(`Fixture loop did not finish: ${run.status}`);
  return run.statePath;
}
