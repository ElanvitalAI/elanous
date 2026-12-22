import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runArgSupervisorTick, type ArgMutationState } from '../../../graph-runner/arg-supervisor.js';
import { argAdjustmentPolicy, type ArgNodeAdjustment } from '../../../graph-runner/arg-node-adjustment.js';
import { runGraph } from '../../../graph-runner/runner.js';

const singleVisit = 1; // 출처: graphs/release/rla/supervisor.yaml single-visit node contract.

// One scene, two seeds (goal-contract proof_budget); all effects enter the production supervisor.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ARG-LOOP-GUARD',
  title: 'Reject loop-creating adjustments and preserve the existing graph state',
  async run(ctx) {
    const root = ctx.universeRoot;
    const seed = ctx.seed % 2 === 0 ? 2 : 1;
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
    const ok = () => ({ outcome: 'ok' as const, evidence: 'synthetic bottleneck' });
    const fixture = JSON.parse(readFileSync(new URL('./m5-arg-loop-guard.fixture.json', import.meta.url), 'utf8'));
    const effect: ArgNodeAdjustment = fixture.adjustment;
    const windowMs = argAdjustmentPolicy().verifyWindowMs;
    // Synthetic queue completions in the SAME policy window, counted by executed handlers.
    let completed = 0, blocked = false;
    const deps = { root, inProcessHandlers: {
      dispatch: () => ({ ok: !blocked, outcome: blocked ? 'fail' : 'ok' }),
      slow: () => { completed += seed; return { ok: true, outcome: 'ok' }; },
      batch: () => { completed += seed + seed; return { ok: true, outcome: 'ok' }; },
    } };
    await runGraph(target, { deps });
    const before = completed;
    blocked = true;
    const paused = await runGraph(target, { deps });
    assert.equal(paused.status, 'failed');
    blocked = false;
    completed = 0;
    const state: ArgMutationState = { graphRevision: 1, effectiveCap: 2 }; // ARG initial revision / cap L2 contract.
    let persistCalls = 0, verifyCalls = 0;
    const tick = (event: string, mutableState: ArgMutationState, edit = effect, gain = true) => runArgSupervisorTick({
      root, loopPath, targetGraphId: 'work', targetRunId: paused.runId, gateEventId: event,
      graphRevision: mutableState.graphRevision!, operation: 'add-node', mutableState, eventTriggerRoot: root,
      ports: { observe: ok, propose: () => ({ ...ok(), effect: edit }), validate: ok,
        persist: () => {
          persistCalls++;
          const saved = JSON.parse(readFileSync(paused.statePath, 'utf8'));
          writeFileSync(paused.statePath, JSON.stringify({ ...saved, ...mutableState }));
        },
        verify: async ({ signal }) => {
          verifyCalls++;
          if (gain) {
            const resumed = await runGraph(target, { resumeRunId: paused.runId, fromNodeId: 'dispatch', deps, signal });
            assert.equal(resumed.status, 'done');
            assert.deepEqual(resumed.path, ['dispatch', 'extra-worker', 'done']);
          }
          return { ...ok(), throughput: { before, after: gain ? completed : before, windowMs } };
        },
      },
    });
    const result = await tick('bottleneck', state);
    assert.equal(result.graphRun.path.at(-1), 'done');
    assert.equal(before, seed === 1 ? 1 : 2);
    assert.equal(completed, seed === 1 ? 2 : 4);
    assert.deepEqual(state.adaptiveNodeAdjustments?.map(edit =>
      [edit.kind, edit.nodeId, edit.sourceNodeId, edit.from, edit.on, edit.previousTo]),
      [['clone-node', 'extra-worker', 'batch', 'dispatch', 'ok', 'slow']]);
    const rows = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.ok(rows.some(row => row.verb === 'apply' && row.outcome === 'ok'));
    assert.ok(rows.some(row => row.verb === 'verify' && row.evidence.includes(seed === 1 ? 'throughput 1 -> 2' : 'throughput 2 -> 4')));
    const capped = await tick('budget', state, { ...effect, nodeId: fixture.overBudgetNode });
    assert.equal(capped.resultType, 'input_required');
    assert.ok(capped.inputRequests && capped.inputRequests.length > 0);
    const fresh = (): ArgMutationState => ({ graphRevision: 1, effectiveCap: 2 }); // Initial ARG state / cap L2.
    const cycleState = fresh();
    const durableBefore = readFileSync(paused.statePath, 'utf8');
    const templateBefore = readFileSync(target, 'utf8');
    persistCalls = 0;
    verifyCalls = 0;
    const cycle = await tick('cycle', cycleState, { ...effect, sourceNodeId: 'cycle' });
    assert.equal(cycle.graphRun.path.at(-1), 'failed');
    assert.deepEqual(cycleState.adaptiveNodeAdjustments ?? [], []);
    assert.deepEqual(cycleState, { graphRevision: 1, effectiveCap: 2 });
    assert.equal(persistCalls, 0);
    assert.equal(verifyCalls, 0);
    assert.equal(readFileSync(paused.statePath, 'utf8'), durableBefore);
    assert.equal(readFileSync(target, 'utf8'), templateBefore);
    const rejection = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).find(row => row.gateEventId === 'cycle' && row.verb === 'apply');
    assert.equal(rejection.outcome, 'fail');
    assert.equal(rejection.beforeRevision, 1);
    assert.equal(rejection.graphRevision, 1);
    assert.ok(rejection.evidence.includes('ARG adjustment introduces a cycle'));
    ctx.recorder.event('arg.loop-rejected', { rejection, persistCalls, verifyCalls });
    const flatState = fresh();
    const flat = await tick('no-gain', flatState, effect, false);
    assert.ok(flat.graphRun.path.includes('rollback'));
    assert.equal(flatState.graphRevision, 1);
    assert.deepEqual(flatState.adaptiveNodeAdjustments, []);
    assert.deepEqual(JSON.parse(readFileSync(paused.statePath, 'utf8')).adaptiveNodeAdjustments, []);
    ctx.recorder.event('arg.loop-guard', { rejected: true, revision: cycleState.graphRevision });
    ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 0, costUsd: 0 });
    return { ok: true };
  },
}];
