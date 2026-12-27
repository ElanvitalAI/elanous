import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from './runner.js';

// Independent baseline: this exercises the existing in-process runner, not a
// claim that the general kit-node registry or all five kit kinds exist yet.
test('mail-route policy executes in process and records its result through runGraph', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-mail-route-sim-'));
  try {
    const graph = join(root, 'graph.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    writeFileSync(graph, `graph_id: kit-mail-route-sim
version: 1
entry_node: route
terminal_nodes: [done]
nodes:
  - { node_id: route, kind: agent, recipe: 'handler:kit-mail-route', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: route, to: done }
`);
    for (const [body, expected] of [['🚨 urgent', true], ['ordinary update', false]] as const) {
      const run = await runGraph(graph, { madeByUs: true,
        input: { body },
        deps: { root },
      });
      expect(run.path).toEqual(['route', 'done']);
      expect(JSON.parse(String(run.nodes[0]?.output))).toEqual({
        outcome: 'done', result: { bypass: expected }, evidence: { policy: 'mail-route' },
      });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
