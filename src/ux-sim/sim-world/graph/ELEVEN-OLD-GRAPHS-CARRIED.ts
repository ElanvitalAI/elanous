import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { InProcessHandlerContext } from '../../../graph-runner/in-process-registry.js';
import { resolve, relative } from 'node:path';
import { parse } from 'yaml';
import { checkWeaveFiles, operationsGraphFiles } from '../../../graph-v2/from-old-form.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { sameEngineInput } from '../../../graph-v2/same-engine-input.js';
import { graphDocument } from '../../../graph-v2/graph-document.js';
import { graphVersionHash } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario } from '../types.js';

const names = ['units/verbs/remember', 'work/body-parity', 'work/hetero-union', 'work/make-review-verify/graph', 'loop-agents/run-doctor/hand-reap', 'triggers/op-pulse', 'ops/tab-utilization', 'units/land/land', 'release/release-loop', 'video/explainer-line', 'wizard/wizard-loop'];
const before = (file: string): string => execFileSync('git', ['show', `origin/main:${file}`], { encoding: 'utf8' });
const normalized = (v: unknown): string => JSON.stringify(v, (_key, x: unknown) => x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x).filter(([key, value]) => !(key === 'recipe' && value === 'none')).sort(([a], [b]) => a.localeCompare(b))) : x);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELEVEN-OLD-GRAPHS-CARRIED', title: 'The eleven graphs keep reader and runner inputs',
  async run(ctx) {
    for (const name of names) {
      const file = `graphs/${name}.yaml`, old = before(file), moved = readFileSync(file, 'utf8');
      assert.equal((parse(moved) as { apiVersion?: string }).apiVersion, 'elanous.dev/graph/v2', file);
      const result = lowerGraphV2(moved, { label: resolve(file), trustedRecipes: true, withoutUnits: true });
      assert.deepEqual(result.errors, [], file);
      assert.ok(result.template, file);
      assert.deepEqual(sameEngineInput(old, moved, { trustedRecipes: true }), [], file);
      assert.equal(normalized(graphDocument(moved, resolve(file))), normalized(graphDocument(old, resolve(file), { justToShow: true })), file);
    }
    // Run a shipped graph with its real converted bytes and a simulated body. The producer has a
    // resolvable output, so an accidental v2 binding is observable, not merely a missing-reference error.
    const parity = 'graphs/work/body-parity.yaml';
    const oldPath = join(ctx.universeRoot, 'old-parity.yaml');
    writeFileSync(oldPath, before(parity));
    writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
    const runs: Array<{ status: string; seen: unknown[] }> = [];
    for (const [index, file] of [oldPath, resolve(parity)].entries()) {
      const seen: unknown[] = [];
      const handlers = {
        'parity-fixture': async () => ({ ok: true, outcome: 'done', result: { handoff: 'resolved-value' } }),
        'body': async (c: InProcessHandlerContext) => { seen.push(c.nodeInput); return { ok: true, outcome: 'PASS', result: {} }; },
      };
      const run = await runGraph(file, { quiet: true, deps: { root: join(ctx.universeRoot, `parity-${index}`), inProcessHandlers: handlers } });
      runs.push({ status: run.status, seen });
    }
    assert.deepEqual(runs[1], runs[0]);
    assert.equal(runs[1]?.status, 'done');
    assert.deepEqual(runs[1]?.seen, [{ focused_test: true, allow_fallback: false, handoff_from: '$fixture.result.handoff' }]);
    // Also drive every literal-bearing body step in the two composition graphs; stop at the
    // real aggregate boundary after recording the dispatched arguments, without a side effect.
    for (const name of ['work/hetero-union', 'work/make-review-verify/graph']) {
      const shipped = resolve(`graphs/${name}.yaml`), source = before(`graphs/${name}.yaml`);
      const oldDir = join(ctx.universeRoot, name); mkdirSync(join(oldDir, 'units'), { recursive: true });
      const oldFile = join(oldDir, 'graph.yaml'); writeFileSync(oldFile, source); writeFileSync(join(oldDir, 'recipes.yaml'), '{}\n');
      if (name.endsWith('/graph')) writeFileSync(join(oldDir, 'plugin.json'), readFileSync(join(resolve(shipped, '..'), 'plugin.json')));
      const unitFile = 'graphs/units/aggregate.yaml';
      try { writeFileSync(join(oldDir, 'units', 'aggregate.yaml'), readFileSync(unitFile)); } catch { /* caller may resolve the shared shipped unit */ }
      const observations: unknown[][] = [];
      for (const [index, file] of [oldFile, shipped].entries()) {
        const seen: unknown[] = [];
        const run = await runGraph(file, { quiet: true, madeByUs: true, deps: { root: join(oldDir, `runs-${index}`), inProcessHandlers: {
          body: async (c: InProcessHandlerContext) => {
            seen.push({ node: c.nodeId, input: c.nodeInput });
            const outcomes: Record<string, string> = { make: 'done', supervise: 'FAIL', ...(name.includes('make-review-verify') ? { verify: 'FAIL' } : {}) };
            return { ok: true, outcome: outcomes[c.nodeId] ?? 'PASS', result: { handoff: 'resolved-value' } };
          },
        } } });
        observations.push(seen);
        assert.ok(run.nodes.length > 0, name);
      }
      assert.deepEqual(observations[1], observations[0], name);
      assert.ok(observations[1]!.length >= 3, name);
    }
    const files = operationsGraphFiles([resolve('graphs')]);
    const inventory = checkWeaveFiles(files, { classifyNonGraphs: true });
    for (const name of ['video/evas-shorts-pipeline.declaration', 'templates/sched-graph-skeleton'])
      assert.equal(inventory.find(row => row.file === resolve(`graphs/${name}.yaml`))?.status, 'other', name);
    const isOld = (text: string): boolean => /^graph_id:/m.test(text);
    const old = files.filter(file => { try { return isOld(before(relative(resolve('.'), file))); } catch { return false; } }).length;
    const now = files.filter(file => isOld(readFileSync(file, 'utf8'))).length;
    // Two were already carried on the current main; the remaining nine must move here.
    assert.equal(old - now, 9);
    const pinned = 'graphs/triggers/guardian-vm-lease.yaml';
    const previous = lowerGraphV2(before(pinned), { label: resolve(pinned), trustedRecipes: true }).template;
    const current = lowerGraphV2(readFileSync(pinned, 'utf8'), { label: resolve(pinned), trustedRecipes: true }).template;
    assert.ok(previous && current);
    assert.equal(graphVersionHash(current), graphVersionHash(previous));
    ctx.recorder.event('eleven-carry', { graphs: names.length, old, now });
    return { ok: true };
  },
}];
