// Runtime eligibility: fallback skips destinations whose required capabilities are unavailable.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import type { SimWorldScenario } from '../types.js';
import { checkRuntimeFallback } from './promise-kept-weave-edge-fallback.js';

const runtimeV2Graph = `apiVersion: elanous.dev/graph/v2
graph: { id: fallback-runtime-scene, version: 1.0.0, layer: flow, purpose: test }
entry: gate
nodes:
  - { id: gate, type: gate }
  - { id: main-sync, type: gate }
  - { id: open-pr, type: gate }
edges:
  - from: gate
    on: outcome
    map: { fail: failed }
    fallback:
      - { node: main-sync, requires: [mergeMain, commitWork] }
      - { node: open-pr, requires: [] }
  - { from: main-sync, to: done }
  - { from: open-pr, to: done }
terminal: [done, failed]
`;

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
    await checkRuntimeFallback(join(ctx.universeRoot, 'runtime'));

    const runtimeRoot = join(ctx.universeRoot, `runtime-s${ctx.seed || 1}`);
    mkdirSync(runtimeRoot, { recursive: true });
    const runtimeGraphPath = join(runtimeRoot, 'fallback-runtime.yaml');
    writeFileSync(runtimeGraphPath, runtimeV2Graph);

    const skipped = await runGraph(runtimeGraphPath, {
      quiet: true,
      runId: `weave-fb-skip-s${ctx.seed || 1}`,
      deps: { root: runtimeRoot, availableCapabilities: ['mergeMain'] },
    });
    assert.equal(skipped.status, 'done');
    assert.deepEqual(skipped.path, ['gate', 'open-pr', 'done']);

    const satisfied = await runGraph(runtimeGraphPath, {
      quiet: true,
      runId: `weave-fb-hit-s${ctx.seed || 1}`,
      deps: { root: runtimeRoot, availableCapabilities: ['mergeMain', 'commitWork'] },
    });
    assert.equal(satisfied.status, 'done');
    assert.deepEqual(satisfied.path, ['gate', 'main-sync', 'done']);

    ctx.recorder.event('fallback-declaration-preserved', { from: 'gate', skippedTo: 'open-pr', satisfiedTo: 'main-sync' });
    return { ok: true };
  },
}];
