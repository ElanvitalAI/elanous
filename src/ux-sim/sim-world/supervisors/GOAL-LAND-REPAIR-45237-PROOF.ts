import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { desktopHomeBody } from '../../../nexus/api/desktop-home-route.js';
import type { SimWorldScenario } from '../types.js';

// LAND-REPAIR-45237 repaired GRAPH-KIND-USAGE-KPI. Inject recipe results at
// the graph runner's real entry, rather than manufacturing a usage record.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45237-PROOF',
  title: 'A graph run records its visited kinds and conditional branch',
  async run({ universeRoot, recorder }) {
    const path = join(universeRoot, 'graph.yaml');
    writeFileSync(path, `graph_id: repair-45237
version: 1
entry_node: choose
terminal_nodes: [done, failed]
nodes:
  - { node_id: choose, kind: agent, recipe: "cmd:choose", max_visits: 1, contract: { inputs: [], tools: none, outputs: [score] } }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: choose, to: done, when: "score >= 50" }
  - { from: choose, to: failed }
`);
    writeFileSync(join(universeRoot, 'recipes.yaml'), 'choose:\n  command: choose\n');
    const run = await runGraph(path, { quiet: true, deps: { root: universeRoot,
      runBash: async () => ({ stdout: '{"score":74}', stderr: '', exitCode: 0 }) } });
    const saved = JSON.parse(readFileSync(join(universeRoot, 'graph-runs', run.graphId, `${run.runId}.json`), 'utf8'));
    const home = await desktopHomeBody({ stateRoot: universeRoot, listOpenDecisions: async () => [] });
    const row = home.graphKindUsage?.runs.find(r => r.runId === run.runId && r.graphId === run.graphId);
    const branch = run.kindUsage?.hiddenDecision;
    const observed = { path: run.path, usage: run.kindUsage, distribution: run.kindDistribution,
      savedUsage: saved.kindUsage, savedDistribution: saved.kindDistribution, home: row };
    recorder.event('graph.kind-usage', observed);
    const ok = run.path.join(',') === 'choose,done'
      && branch?.detected === true && branch.branches.length === 1
      && branch.branches[0]?.from === 'choose' && branch.branches[0]?.to === 'done'
      && run.kindUsage?.total === 2 && run.kindDistribution?.counts.llm === 1 && run.kindDistribution.counts.verify === 1
      && JSON.stringify(saved.kindUsage) === JSON.stringify(run.kindUsage)
      && JSON.stringify(saved.kindDistribution) === JSON.stringify(run.kindDistribution)
      && JSON.stringify(row?.kindUsage) === JSON.stringify(run.kindUsage)
      && JSON.stringify(row?.kindDistribution) === JSON.stringify(run.kindDistribution);
    return ok ? { ok: true } : { ok: false, reason: 'graph kind usage was not recorded and surfaced', diff: JSON.stringify(observed) };
  },
}];
