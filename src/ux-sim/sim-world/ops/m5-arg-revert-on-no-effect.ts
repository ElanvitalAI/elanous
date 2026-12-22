import assert from 'node:assert/strict';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runArgSupervisorTick, type ArgMutationState } from '../../../graph-runner/arg-supervisor.js';
import { withArgNodeAdjustments, type ArgNodeAdjustment } from '../../../graph-runner/arg-node-adjustment.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { runGraph } from '../../../graph-runner/runner.js';

const singleVisit = 1; // 출처: graphs/release/rla/supervisor.yaml single-visit node contract.

// One scene, two seeds (goal-contract proof_budget); all effects enter the production supervisor.
async function runNoEffectScene(ctx: SimWorldScenarioContext) {
  const { universeRoot: root } = ctx;
  const seed = ctx.seed % 2 === 1 ? 1 : 2;
  const loop = join(root, 'loop');
  mkdirSync(loop);
  const release = resolve(import.meta.dir, '../../../../graphs/release');
  for (const name of ['supervisor.yaml', 'recipes.yaml']) copyFileSync(join(release, 'rla', name), join(loop, name));
  for (const name of ['release-edge-vocabulary.yaml', 'macrophage-subscriber.yaml']) copyFileSync(join(release, name), join(root, name));
  writeFileSync(join(root, 'recipes.yaml'), '{}');
  const target = join(root, 'work.yaml'), loopPath = join(loop, 'loop.yaml');
  writeFileSync(loopPath, `apiVersion: elanous.dev/loop/v1
id: 'loop:work-watch@1'
card: { title: Work supervisor, supervises: [work], role: primary, extensions: [elanous.dev/arg] }
authority: [reroute, add-node, repair, hitl]
policy: { scope: run, approval: { resultType: input_required } }
knowledgePacks: [../release-edge-vocabulary.yaml, ../macrophage-subscriber.yaml]
templateMemory: { graph: ../work.yaml }
graph: ./supervisor.yaml
`);
  writeFileSync(target, `graph_id: work
version: 1
entry_node: dispatch
terminal_nodes: [done]
supervisors:
  - { ref: 'loop:work-watch@1', role: primary, scope: run, authority: [reroute, add-node, repair, hitl], requires: [elanous.dev/arg] }
nodes:
  - { node_id: dispatch, kind: gate, recipe: 'handler:dispatch', max_visits: ${singleVisit} }
  - { node_id: slow, kind: gate, recipe: 'handler:slow', max_visits: ${singleVisit} }
  - { node_id: batch, kind: gate, recipe: 'handler:batch', max_visits: ${singleVisit} }
  - { node_id: cycle, kind: gate, recipe: none, max_visits: ${singleVisit} }
  - { node_id: done, kind: gate, recipe: none, max_visits: ${singleVisit} }
edges:
  - { from: dispatch, on: outcome, map: { ok: slow } }
  - { from: slow, on: outcome, map: { ok: done } }
  - { from: batch, on: outcome, map: { ok: done } }
  - { from: cycle, on: outcome, map: { ok: dispatch } }
`);
  const ok = () => ({ outcome: 'ok' as const, evidence: 'Synthetic queue is blocked' });
  const effect: ArgNodeAdjustment = { kind: 'clone-node', nodeId: `extra-worker-${seed}`, sourceNodeId: 'batch',
    from: 'dispatch', on: 'ok', previousTo: 'slow', rationale: 'Queued work can use the declared batch recipe' };
  // Cell contract: 20 minutes, independent of the product policy reader.
  const windowMs = 1200000;
  // Synthetic queue completions in the SAME policy window, counted by executed handlers.
  let completed = 0, blocked = false;
  const deps = { root, inProcessHandlers: {
    dispatch: () => ({ ok: !blocked, outcome: blocked ? 'fail' : 'ok' }),
    slow: () => { completed += seed; return { ok: true, outcome: 'ok' }; },
    batch: () => { completed += seed; return { ok: true, outcome: 'ok' }; },
  } };
  await runGraph(target, { deps });
  const before = completed;
  blocked = true;
  const paused = await runGraph(target, { deps });
  assert.equal(paused.status, 'failed');
  blocked = false;
  completed = 0;
  const state: ArgMutationState = { graphRevision: 1, effectiveCap: 2 }; // ARG initial revision / cap L2 contract.
  const persistedRevisions: number[] = [];
  const tick = (event: string, mutableState: ArgMutationState, edit = effect) => runArgSupervisorTick({
    root, loopPath, targetGraphId: 'work', targetRunId: paused.runId, gateEventId: event,
    graphRevision: mutableState.graphRevision!, operation: 'add-node', mutableState, eventTriggerRoot: root,
    ports: { observe: ok, propose: () => ({ ...ok(), evidence: 'Use batch capacity', effect: edit }),
      validate: () => ({ ...ok(), evidence: 'Recipe and edge are authorized' }),
      persist: () => {
        persistedRevisions.push(mutableState.graphRevision!);
        const saved = JSON.parse(readFileSync(paused.statePath, 'utf8'));
        writeFileSync(paused.statePath, JSON.stringify({ ...saved, ...mutableState }));
      },
      verify: async ({ signal }) => {
        const resumed = await runGraph(target, { resumeRunId: paused.runId, fromNodeId: 'dispatch', deps, signal });
        assert.equal(resumed.status, 'done');
        assert.ok(resumed.path.includes(effect.nodeId));
        assert.ok(!resumed.path.includes('slow'));
        return { ...ok(), throughput: { before, after: completed, windowMs } };
      },
    },
  });
  const ledger = () => readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line));
  const result = await tick('no-gain', state);
  assert.deepEqual(result.graphRun.path, ['observe', 'propose', 'validate', 'apply', 'verify', 'rollback', 'failed']);
  assert.equal(result.graphRun.path.filter(node => node === 'rollback').length, 1);
  const rows = ledger();
  assert.equal(rows.filter(row => row.verb === 'rollback').length, 1);
  assert.equal(rows.find(row => row.verb === 'apply').graphRevision, 2);
  assert.equal(rows.find(row => row.verb === 'verify').outcome, 'fail');
  assert.deepEqual(rows.find(row => row.verb === 'verify').throughput,
    seed === 1 ? { before: 1, after: 1, windowMs: 1200000 } : { before: 2, after: 2, windowMs: 1200000 });
  assert.equal(rows.find(row => row.verb === 'rollback').outcome, 'ok');
  const restored = { graphRevision: 1, effectiveCap: 2, adaptiveNodeAdjustments: [],
    adaptiveGraphEdges: [], adaptiveGraphVocabulary: [], adaptiveSkippedNodes: [], adaptiveRewiredEdges: [] };
  assert.deepEqual(state, restored);
  assert.deepEqual(persistedRevisions, [2, 1]);
  const saved = JSON.parse(readFileSync(paused.statePath, 'utf8'));
  for (const [key, value] of Object.entries(restored)) assert.deepEqual(saved[key], value);
  const template = parseGraphTemplateYaml(readFileSync(target, 'utf8'), target).template!;
  const effectiveGraph = withArgNodeAdjustments(template, saved.adaptiveNodeAdjustments);
  assert.deepEqual(effectiveGraph.nodes.map(node => node.nodeId), ['dispatch', 'slow', 'batch', 'cycle', 'done']);
  assert.deepEqual(effectiveGraph.edges.map(edge => [edge.from, edge.map]), [
    ['dispatch', { ok: 'slow' }], ['slow', { ok: 'done' }],
    ['batch', { ok: 'done' }], ['cycle', { ok: 'dispatch' }],
  ]);
  ctx.recorder.event('arg.no-effect-restored', { rollbackCount: 1, graphRevision: state.graphRevision, persistedRevisions });
  return { ok: true as const };
}

// Process lifecycle edges are n/a: this scene uses in-process graph handlers only.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ARG-REVERT-ON-NO-EFFECT',
  title: 'No-effect adjustment restores the prior graph exactly once',
  run: runNoEffectScene,
}];
