import { strict as assert } from 'node:assert';
import { validateWorkflow } from '../../../workflow-runtime/schema.js';
import { workflowToGraph } from '../../../graph-unify/wf-to-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65780-PROOF',
  title: 'Graph calls and subworkflows remain distinct after integration',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const nodes = [
      { id: 'call', call: 'unit@1', arguments: 'hello' },
      { id: 'nested', kind: 'subworkflow', workflow: 'child-flow', inputs: { value: 'hello' } },
    ];
    const result = validateWorkflow({ name: 'branch', description: 'branch', nodes });
    assert.equal(result.ok, true);
    assert.deepEqual(result.workflow?.nodes, nodes);
    assert.ok(result.workflow);
    const graph = workflowToGraph(result.workflow);
    if (!graph.ok) return { ok: false, diff: graph.reason };
    assert.deepEqual(graph.graph.template.nodes.map(node => node.kind), ['subgraph', 'subworkflow']);
    const invalid = validateWorkflow({ name: 'branch', description: 'branch', nodes: [{ id: 'call', call: ' ' }] });
    assert.equal(invalid.ok, false);
    assert.deepEqual(invalid.issues, [{ path: 'nodes[0].call', message: "'call' must be a non-empty string" }]);
    ctx.recorder.event('workflow-variants', { call: 'subgraph', nested: 'subworkflow', invalidRejected: true });
    return { ok: true };
  },
}];
