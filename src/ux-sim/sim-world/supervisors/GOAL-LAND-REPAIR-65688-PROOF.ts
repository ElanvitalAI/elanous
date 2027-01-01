import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { releaseSimCutNode } from '../../release-sim-rig.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65688-PROOF',
  title: 'Release simulation derives its cut node from the historical graph',
  async run(ctx) {
    const fixture = readFileSync(new URL('../../../../scripts/release-loop/fixtures/release-loop-before-62749.yaml', import.meta.url), 'utf8');
    assert.equal(releaseSimCutNode(fixture), 'cut-branch');
    assert.equal(releaseSimCutNode('entry_node: start\nedges:\n  - { from: start, map: { ok: next } }\n'), 'next');
    for (const invalid of ['', 'entry_node: start\nedges: []\n', 'entry_node: start\nedges:\n  - { from: start, map: { ok: "" } }\n']) {
      assert.throws(() => releaseSimCutNode(invalid), /release graph entry has no successful cut transition/);
    }
    ctx.recorder.event('release-cut-node', { fixture: 'cut-branch', changedGraph: 'next', invalidRejected: true });
    return { ok: true };
  },
}];
