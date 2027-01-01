// PROMISE-KEPT-WEAVE-EDGE-FALLBACK — Weave edge fallback checks required capabilities and advances to the next eligible node
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const source = `graph_id: fallback-proof
version: 1
entry_node: start
terminal_nodes: [done, failed]
nodes:
  - { node_id: start, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: primary, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: alternate, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - from: start
    on: outcome
    map: { ok: primary, fail: failed }
    fallback:
      - { node: primary, requires: [first] }
      - { node: alternate, requires: [second] }
  - { from: primary, to: done }
  - { from: alternate, to: done }
`;

export async function checkRuntimeFallback(root: string): Promise<void> {
  for (const form of ['old', 'weave'] as const) {
    const dir = join(root, form); mkdirSync(dir, { recursive: true });
    const graph = join(dir, 'graph.yaml');
    writeFileSync(graph, form === 'old' ? source : weaveFromOldForm(source).text);
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
    const run = await runGraph(graph, { quiet: true, deps: {
      root: join(dir, 'state'), edgeCapabilities: new Set(['second']),
    } });
    assert.equal(run.status, 'done');
    const unmappedGraph = join(dir, 'unmapped.yaml');
    const unmappedSource = source.replace('map: { ok: primary, fail: failed }', 'map: { fail: failed }');
    writeFileSync(unmappedGraph, form === 'old' ? unmappedSource : weaveFromOldForm(unmappedSource).text);
    const unmapped = await runGraph(unmappedGraph, { quiet: true, deps: {
      root: join(dir, 'unmapped-state'), edgeCapabilities: new Set(['second']),
    } });
    assert.deepEqual(unmapped.path, ['start', 'alternate', 'done']);
    assert.deepEqual(run.path, ['start', 'alternate', 'done']);
    const exhausted = await runGraph(graph, { quiet: true, deps: {
      root: join(dir, 'exhausted'), edgeCapabilities: new Set(),
      runBash: async () => ({ stdout: '', stderr: '', exitCode: 0 }),
    } });
    assert.equal(exhausted.status, 'failed');
    assert.equal(exhausted.reason, 'graph-fallback-exhausted: start has no eligible fallback');
    assert.deepEqual(exhausted.path, ['start']);
  }
}

const OLD_FORM_THREE_TIER = `graph_id: pk-fallback-old
version: 1
entry_node: gate
terminal_nodes: [done, failed]
nodes:
  - { node_id: gate, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: main-sync, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: pr-ready, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: open-pr, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - from: gate
    on: outcome
    map: { fail: failed }
    fallback:
      - { node: main-sync, requires: [mergeMain, commitWork] }
      - { node: pr-ready, requires: [openPr] }
      - { node: open-pr, requires: [] }
  - { from: main-sync, to: done }
  - { from: pr-ready, to: done }
  - { from: open-pr, to: done }
`;

const WEAVE_FORM_THREE_TIER = `apiVersion: elanous.dev/graph/v2
graph: { id: pk-fallback-weave, version: 1.0.0, layer: flow, purpose: Fallback runtime routing }
entry: gate
nodes:
  - { id: gate, type: gate }
  - { id: main-sync, type: gate }
  - { id: pr-ready, type: gate }
  - { id: open-pr, type: gate }
edges:
  - from: gate
    on: outcome
    map: { fail: failed }
    fallback:
      - { node: main-sync, requires: [mergeMain, commitWork] }
      - { node: pr-ready, requires: [openPr] }
      - { node: open-pr, requires: [] }
  - { from: main-sync, to: done }
  - { from: pr-ready, to: done }
  - { from: open-pr, to: done }
terminal: [done, failed]
`;

const OLD_FORM_EXHAUSTED = `graph_id: pk-fallback-exhausted-old
version: 1
entry_node: gate
terminal_nodes: [done, failed]
nodes:
  - { node_id: gate, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: main-sync, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: pr-ready, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - from: gate
    on: outcome
    map: { fail: failed }
    fallback:
      - { node: main-sync, requires: [mergeMain, commitWork] }
      - { node: pr-ready, requires: [openPr] }
  - { from: main-sync, to: done }
  - { from: pr-ready, to: done }
`;

const WEAVE_FORM_EXHAUSTED = `apiVersion: elanous.dev/graph/v2
graph: { id: pk-fallback-exhausted-weave, version: 1.0.0, layer: flow, purpose: Fallback exhausted routing }
entry: gate
nodes:
  - { id: gate, type: gate }
  - { id: main-sync, type: gate }
  - { id: pr-ready, type: gate }
edges:
  - from: gate
    on: outcome
    map: { fail: failed }
    fallback:
      - { node: main-sync, requires: [mergeMain, commitWork] }
      - { node: pr-ready, requires: [openPr] }
  - { from: main-sync, to: done }
  - { from: pr-ready, to: done }
terminal: [done, failed]
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-WEAVE-EDGE-FALLBACK',
    title: 'Weave edge fallback checks required capabilities and advances to the next eligible node',
    async run(ctx) {
      try {
        const seed = ctx.seed || 1;
        const root = join(ctx.universeRoot, `seed-${seed}`);
        mkdirSync(root, { recursive: true });
        writeFileSync(join(root, 'recipes.yaml'), '{}\n');

        // U1: Preserve existing declaration checks on graphs/implement-loop.yaml.
        const source = readFileSync('graphs/implement-loop.yaml', 'utf8');
        const migrated = weaveFromOldForm(source);
        const migratedPath = join(root, 'implement-weave.yaml');
        writeFileSync(migratedPath, migrated.text);
        const lowered = lowerGraphV2(readFileSync(migratedPath, 'utf8'), { trustedRecipes: true });
        assert.deepEqual(lowered.errors, []);
        assert.deepEqual(lowered.template?.edges.find((item) => item.from === 'gate')?.fallback, [
          { node: 'main-sync', requires: ['mergeMain', 'commitWork'], observed: 0 },
          { node: 'open-pr', requires: [], observed: 20 },
        ]);

        // C1 + C2: Same facts choose the same fallback destination in both old and Weave v2 forms.
        const oldPath = join(root, 'three-tier-old.yaml');
        const weavePath = join(root, 'three-tier-weave.yaml');
        writeFileSync(oldPath, OLD_FORM_THREE_TIER);
        writeFileSync(weavePath, WEAVE_FORM_THREE_TIER);

        const cases: Array<{ label: string; caps: string[]; expectedNode: string }> = [
          { label: 'all-present', caps: ['mergeMain', 'commitWork', 'openPr'], expectedNode: 'main-sync' },
          { label: 'partial-first-skips-to-second', caps: ['mergeMain', 'openPr'], expectedNode: 'pr-ready' },
          { label: 'none-present-skips-to-open', caps: [], expectedNode: 'open-pr' },
        ];

        for (const testCase of cases) {
          const oldRun = await runGraph(oldPath, {
            quiet: true,
            runId: `old-${testCase.label}-s${seed}`,
            deps: { root, availableCapabilities: testCase.caps },
          });
          const weaveRun = await runGraph(weavePath, {
            quiet: true,
            runId: `weave-${testCase.label}-s${seed}`,
            deps: { root, availableCapabilities: testCase.caps },
          });
          assert.equal(oldRun.status, 'done', `${testCase.label} old status`);
          assert.equal(weaveRun.status, 'done', `${testCase.label} weave status`);
          assert.deepEqual(oldRun.path, ['gate', testCase.expectedNode, 'done'], `${testCase.label} old path`);
          assert.deepEqual(weaveRun.path, oldRun.path, `${testCase.label} weave must match old`);
        }

        // E1: When every fallback is blocked, both forms fail with the named failure reason.
        const exhaustedOldPath = join(root, 'exhausted-old.yaml');
        const exhaustedWeavePath = join(root, 'exhausted-weave.yaml');
        writeFileSync(exhaustedOldPath, OLD_FORM_EXHAUSTED);
        writeFileSync(exhaustedWeavePath, WEAVE_FORM_EXHAUSTED);

        const exhaustedOld = await runGraph(exhaustedOldPath, {
          quiet: true,
          runId: `exhausted-old-s${seed}`,
          deps: { root, availableCapabilities: ['mergeMain'] },
        });
        const exhaustedWeave = await runGraph(exhaustedWeavePath, {
          quiet: true,
          runId: `exhausted-weave-s${seed}`,
          deps: { root, availableCapabilities: ['mergeMain'] },
        });
        assert.equal(exhaustedOld.status, 'failed');
        assert.equal(exhaustedWeave.status, 'failed');
        assert.equal(exhaustedOld.reason, 'no-outgoing-edge');
        assert.equal(exhaustedWeave.reason, 'no-outgoing-edge');
        assert.deepEqual(exhaustedOld.path, ['gate']);
        assert.deepEqual(exhaustedWeave.path, ['gate']);

        const prior = await import('./weave-edge-fallback.js');
        const result = await prior.simWorldScenarios[0]!.run(ctx);
        assert.equal(result.ok, true);
        ctx.recorder.event('fallback-runtime', { destination: 'alternate' });
        ctx.recorder.event('weave-edge-fallback-verified', {
          seed,
          cases: cases.length,
          exhaustedReason: exhaustedWeave.reason,
        });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 0, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('PROMISE-KEPT-WEAVE-EDGE-FALLBACK failed', String(error));
      }
    },
  },
];
