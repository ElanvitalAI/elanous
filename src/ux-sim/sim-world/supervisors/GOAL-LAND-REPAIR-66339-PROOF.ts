import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { draftElanBundle } from '../../../loop-agent/v3/agent-draft.js';
import { readElanTemplate } from '../../../loop-agent/v3/hire-checks.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { createElanUnitHandler } from '../../../graph-runner/runner/elan-unit.js';
import { createUnionUnitHandler } from '../../../graph-runner/runner/union-unit.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66339-PROOF',
  title: 'Union parts and downstream goal binding work together',
  async run(ctx) {
    const root = ctx.universeRoot, path = join(root, 'weave.yaml');
    writeFileSync(join(root, 'recipes.yaml'), '{}\n');
    const dir = join(root, 'elans', 'writer'); mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(draftElanBundle({ id: 'writer', title: 'Writer', soul: 'Write a letter' }, readElanTemplate('mission')).files)) writeFileSync(join(dir, name), text);
    writeFileSync(path, `apiVersion: elanous.dev/graph/v2
graph: { id: repair-weave, version: 1.0.0, layer: flow, purpose: test the merged union }
entry: work
nodes:
  - { id: work, type: subgraph, call: 'union:sequential@^1', with: { question: What next?, parts: [north] }, budget: { inner_steps: 4 } }
  - { id: next, type: subgraph, call: 'elan:writer@^1', with: { goal: '$work.result.answer' }, budget: { inner_steps: 4 } }
edges:
  - { from: work, on: outcome, map: { done: next, open: next, failed: failed } }
  - { from: next, on: outcome, map: { done: done, failed: failed } }
terminal: [done, failed]
`);
    const goals: string[] = [];
    const state = await runGraph(path, { quiet: true, input: { ask: 'ask', context: {}, prior: {} }, deps: { root: join(root, 'state'), inProcessHandlers: {
      'union-unit': createUnionUnitHandler(async () => ({ ok: true, output: 'Choose north' })),
      'elan-unit': createElanUnitHandler({ start: async (_id, req) => { goals.push(req.goal); return { id: 'letter', done: Promise.resolve({ verdict: 'done', reason: 'written', artifacts: [] }) }; } }),
    } } });
    assert.equal(state.status, 'done');
    assert.deepEqual(state.path, ['work', 'next', 'done']);
    assert.deepEqual(goals, ['Choose north']);
    return { ok: true };
  },
}];
