// PR #57481 rebuild proof: exercise the existing fleet scene, then pin metadata boundaries.
import assert from 'node:assert/strict';
import { canvasOperationsSummary, emptyGraph, fromYaml, toYaml } from '../../../../apps/pwa/src/components/editor/graph-canvas-model.js';
import { simWorldScenarios as fleetScenarios } from '../fleet/weave-canvas-opens-ops.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-57481-PROOF',
  title: 'Operations canvas preserves its scene and metadata boundaries',
  async run(ctx) {
    // The fleet scene uses the real editor, a fake client and a 69-node graph;
    // it asserts summary, layout-only save bytes, card count and minimum zoom.
    const result = await fleetScenarios[0]!.run(ctx);
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(canvasOperationsSummary(emptyGraph('empty')), { owner: null, trigger: null, handlers: [], commands: [] });
    const source = `apiVersion: elanous.dev/graph/v2\ngraph: { id: boundaries }\nowner: top\ntrigger: top-trigger\nloop: { owner: loop, trigger: loop-trigger }\nops: { owner: ops, trigger: ops-trigger }\nentry: one\nnodes:\n  - { id: one, type: agent, recipe: 'handler:check' }\n  - { id: two, type: agent, recipe: 'handler:check' }\n  - { id: three, type: agent, recipe: 'cmd:run' }\nedges: []\n`;
    const graph = fromYaml(source);
    assert.deepEqual(canvasOperationsSummary(graph), { owner: 'ops', trigger: 'ops-trigger', handlers: ['check'], commands: ['run'] });
    assert.equal(toYaml(graph), source);
    ctx.recorder.event('canvas.operations.boundaries', { precedence: 'ops', duplicates: 'collapsed', bytes: 'preserved', empty: true });
    return { ok: true };
  },
}];
