import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultProductionInProcessHandlers } from '../../../graph-runner/in-process-registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-REGISTRY-BASELINE',
  title: 'Baseline exposes the hand registry dispatch gap',
  async run(ctx) {
    const root = ctx.universeRoot;
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const graph = join(root, 'hand-registry-baseline.yaml');
    writeFileSync(graph, `graph_id: hand-registry-baseline
version: 1
entry_node: hand
terminal_nodes: [done, failed]
nodes:
  - { node_id: hand, kind: agent, recipe: 'handler:hand-turn', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: hand, on: outcome, map: { completed: done, invalid: failed } }
`);
    const count = Object.keys(defaultProductionInProcessHandlers()).filter(name => name === 'hand-turn').length;
    let error = '';
    try {
      await runGraph(graph, { madeByUs: true, input: { task: 'synthetic hand' }, deps: { root } });
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
    ctx.recorder.event('hand-registry.baseline', { registrations: count, error });
    const ok = count === 0 && error === 'unknown in-process handler for hand: hand-turn';
    return ok ? { ok: true } : { ok: false, reason: 'hand registry baseline changed', diff: JSON.stringify({ count, error }) };
  },
}];
