// WEAVE-EDGE-WHEN — compare old and Weave execution through the real runner.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const old = `graph_id: when-scene
version: 1
entry_node: decide
terminal_nodes: [done]
nodes:
  - { node_id: decide, kind: agent, recipe: 'cmd:decide', max_visits: 1, contract: { inputs: [], tools: none, outputs: [score] } }
  - { node_id: a, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: b, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: c, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: d, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: fallback, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: decide, to: a, when: 'score >= 90' }
  - { from: decide, to: b, when: 'score >= 70' }
  - { from: decide, to: c, when: 'score >= 50' }
  - { from: decide, to: d, when: 'score >= 30' }
  - { from: decide, to: fallback }
  - { from: a, to: done }
  - { from: b, to: done }
  - { from: c, to: done }
  - { from: d, to: done }
  - { from: fallback, to: done }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-EDGE-WHEN', title: 'Weave conditional edges follow their conditions',
  async run(ctx) {
    try {
      const weave = weaveFromOldForm(old).text;
      const lowered = lowerGraphV2(weave, { trustedRecipes: true });
      assert.deepEqual(lowered.errors, []);
      assert.ok(lowered.oldForm);
      // Untrusted Weave must also carry the condition, not silently discard it.
      const plain = parse(weave) as { nodes: Array<{ recipe?: string }> };
      delete plain.nodes[0]!.recipe;
      const untrusted = lowerGraphV2(stringify(plain));
      assert.deepEqual(untrusted.errors, []);
      assert.equal(untrusted.template?.edges[0]?.when, 'score >= 90');
      const noDefault = lowerGraphV2(weave.replace(/^.*from: decide, to: fallback.*\n/m, ''), { trustedRecipes: true });
      assert.ok(noDefault.errors.length > 0, 'when without a default must be refused');
      const root = join(ctx.universeRoot, 'when');
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'recipes.yaml'), 'decide:\n  command: decide\n');
      const expected: Array<[number, string]> = [[95, 'a'], [75, 'b'], [55, 'c'], [35, 'd'], [0, 'fallback']];
      for (const [form, text] of [['old', old], ['weave', stringify(lowered.oldForm)]] as const) {
        const path = join(root, `${form}.yaml`);
        writeFileSync(path, text);
        for (const [score, target] of expected) {
          const run = await runGraph(path, { quiet: true, deps: { root, runBash: async () => ({ stdout: JSON.stringify({ score }), stderr: '', exitCode: 0 }) } });
          assert.equal(run.status, 'done');
          assert.deepEqual(run.path, ['decide', target, 'done'], `${form} score ${score}`);
        }
      }
      ctx.recorder.event('when-routes', { cases: 10, missingDefault: 'refused' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('conditional edge check failed', String(error));
    }
  },
}];
