import { join } from 'node:path';
import { validateUnitCalls } from '../../../graph-runner/runner.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-805EEA65A3B11382755A-REST-REMAINING';
const caller = `graph_id: core-verb-scene
version: 1
entry_node: decide
terminal_nodes: [done]
nodes:
  - { node_id: decide, kind: subgraph, recipe: none, max_visits: 1, call: verb-decide@1, budget: { inner_steps: 8 }, contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence] } }
  - { node_id: make, kind: subgraph, recipe: none, max_visits: 1, call: verb-make@1, budget: { inner_steps: 8 }, contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence] } }
  - { node_id: watch, kind: subgraph, recipe: none, max_visits: 1, call: verb-watch@1, budget: { inner_steps: 8 }, contract: { inputs: [ask, context, prior], tools: none, outputs: [result, evidence] } }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: decide, on: outcome, map: { done: make, rework: make, needs-human: make, failed: make } }
  - { from: make, on: outcome, map: { done: watch, rework: watch, needs-human: watch, failed: watch } }
  - { from: watch, on: outcome, map: { done: done, rework: done, needs-human: done, failed: done } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Three core verb calls keep distinct resolved contracts',
  async run(ctx) {
    const path = join(process.cwd(), 'graphs/work/core-verb-scene.yaml');
    const parsed = parseGraphTemplateYaml(caller, path);
    if (parsed.errors.length || !parsed.template) return simWorldFailure(`caller parse failed: ${parsed.errors.join('; ')}`);
    const resolved = validateUnitCalls(parsed.template, path);
    const answers = ['decide', 'make', 'watch'].map(key => ({
      graphId: resolved.get(key)?.template.graphId,
      unit: resolved.get(key)?.template.unit,
    }));
    const expectedIds = ['verb-decide', 'verb-make', 'verb-watch'];
    const expected = [
      { graphId: expectedIds[0], unit: { inputs: ['ask', 'context', 'prior'], outputs: ['result', 'evidence'], exits: ['done', 'rework', 'needs-human', 'failed'], shapePoints: { recipe: ['decision'] } } },
      { graphId: expectedIds[1], unit: { inputs: ['ask', 'context', 'prior'], outputs: ['result', 'evidence'], exits: ['done', 'rework', 'needs-human', 'failed'], shapePoints: { recipe: ['make'] } } },
      { graphId: expectedIds[2], unit: { inputs: ['ask', 'context', 'prior'], outputs: ['result', 'evidence'], exits: ['done', 'rework', 'needs-human', 'failed'], shapePoints: { recipe: ['watch'] } } },
    ];
    ctx.recorder.event('core-verb-resolutions', { answers });
    if (resolved.size !== 3 || new Set(answers.map(answer => answer.graphId)).size !== 3 || JSON.stringify(answers) !== JSON.stringify(expected)) {
      return simWorldFailure(`unexpected or duplicate unit resolutions: ${JSON.stringify(answers)}`);
    }
    return { ok: true };
  },
}];
