import assert from 'node:assert/strict';
import { listTemplateCatalog } from '../../../nexus/api/workflow-templates.js';
import { parseWorkflowYaml } from '../../../workflow-runtime/parser.js';
import { workflowToGraph, walkWorkflowGraph } from '../../../graph-unify/wf-to-graph.js';
import { simWorldScenarios as original } from '../graph/SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-64305-PROOF',
  title: 'Pile of papers template and boundaries',
  async run(ctx) {
    const entry = listTemplateCatalog().find(item => item.id === 'pile-into-one-table');
    assert.ok(entry, 'pile template must be available in the shipped catalog');
    assert.equal(entry.title, '서류 더미를 한 표로');
    const parsed = parseWorkflowYaml(entry.yaml);
    assert.equal(parsed.ok, true, JSON.stringify(parsed.issues));
    assert.ok(parsed.workflow);
    const projected = workflowToGraph(parsed.workflow);
    assert.ok(projected.ok, projected.ok ? '' : projected.reason);
    const node = parsed.workflow.nodes.find(candidate => candidate.id === 'tabulate');
    assert.ok(node && 'call' in node);
    assert.equal(node.call, 'union:map-reduce@^1');
    assert.deepEqual(projected.graph.recipes.tabulate, node);
    assert.ok(walkWorkflowGraph(projected.graph).includes('tabulate'));
    const scenario = original.find(item => item.id === 'SIX-WAYS-A-TEMPLATE-FOR-A-PILE-OF-PAPERS');
    assert.ok(scenario);
    const result = await scenario.run(ctx);
    assert.equal(result.ok, true, 'original pile scene must pass');
    ctx.recorder.event('pile-template-projection', { call: node.call, originalScene: scenario.id });
    return { ok: true };
  },
}];
