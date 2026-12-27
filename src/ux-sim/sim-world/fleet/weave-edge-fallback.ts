// Partial evidence: migration preserves declared fallbacks. Runtime eligibility is not yet implemented.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-EDGE-FALLBACK',
  title: 'Weave preserves fallback declarations',
  async run(ctx) {
    const source = readFileSync('graphs/implement-loop.yaml', 'utf8');
    const migrated = weaveFromOldForm(source);
    const path = join(ctx.universeRoot, 'weave.yaml');
    writeFileSync(path, migrated.text);
    const result = lowerGraphV2(readFileSync(path, 'utf8'), { trustedRecipes: true });
    assert.deepEqual(result.errors, []);
    const edge = result.template?.edges.find(item => item.from === 'gate');
    assert.deepEqual(edge?.fallback, [
      { node: 'main-sync', requires: ['mergeMain', 'commitWork'], observed: 0 },
      { node: 'open-pr', requires: [], observed: 20 },
    ]);
    const simple = lowerGraphV2(`apiVersion: elanous.dev/graph/v2\ngraph: { id: fallback-scene, version: 1.0.0, layer: flow, purpose: test }\nentry: start\nnodes: [{ id: start, type: gate }, { id: alternate, type: gate }]\nedges: [{ from: start, to: done, fallback: [{ node: alternate, requires: [ready] }] }, { from: alternate, to: done }]\nterminal: [done]\n`);
    assert.deepEqual(simple.errors, []);
    assert.deepEqual(simple.template?.edges[0]?.fallback, [{ node: 'alternate', requires: ['ready'] }]);
    ctx.recorder.event('fallback-declaration-preserved', { from: 'gate' });
    return { ok: true };
  },
}];
