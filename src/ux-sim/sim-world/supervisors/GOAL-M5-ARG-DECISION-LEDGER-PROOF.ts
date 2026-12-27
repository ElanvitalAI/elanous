import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runArgSupervisorTick, type ArgMutationState } from '../../../graph-runner/arg-supervisor.js';
import { argAdjustmentPolicy, type ArgNodeAdjustment } from '../../../graph-runner/arg-node-adjustment.js';
import { runGraph } from '../../../graph-runner/runner.js';

const singleVisit = 1; // 출처: graphs/release/rla/supervisor.yaml single-visit node contract.

// One scene, two seeds (goal-contract proof_budget); all effects enter the production supervisor.
export async function runDecisionLedgerScene(seed = 1) {
  const root = mkdtempSync(join(tmpdir(), 'arg-ledger-'));
  try {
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
    const windowMs = argAdjustmentPolicy().verifyWindowMs;
    assert.equal(windowMs, 20 * 60 * 1000); // E1's no-gain window is twenty minutes.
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
    const tick = (event: string, mutableState: ArgMutationState, edit = effect, gain = true) => runArgSupervisorTick({
      root, loopPath, targetGraphId: 'work', targetRunId: paused.runId, gateEventId: event,
      graphRevision: mutableState.graphRevision!, operation: 'add-node', mutableState, eventTriggerRoot: root,
      ports: { observe: ok, propose: () => ({ ...ok(), evidence: 'Use batch capacity', effect: edit }),
        validate: () => ({ ...ok(), evidence: 'Recipe and edge are authorized' }),
        persist: () => {
          const saved = JSON.parse(readFileSync(paused.statePath, 'utf8'));
          writeFileSync(paused.statePath, JSON.stringify({ ...saved, ...mutableState }));
        },
        verify: async ({ signal }) => {
          if (gain) {
            const resumed = await runGraph(target, { resumeRunId: paused.runId, fromNodeId: 'dispatch', deps, signal });
            assert.equal(resumed.status, 'done');
            assert.ok(resumed.path.includes(effect.nodeId));
            assert.ok(!resumed.path.includes('slow'));
          }
          return { ...ok(), throughput: { before, after: gain ? completed : before, windowMs } };
        },
      },
    });
    const ledger = () => readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const expected = { metric: 'throughput', comparison: 'increase', windowMs };
    const basis = { observe: 'Synthetic queue is blocked', propose: 'Use batch capacity',
      validate: 'Recipe and edge are authorized' };
    const result = await tick('bottleneck', state);
    assert.equal(result.graphRun.path.at(-1), 'done');
    const verified = ledger().find(row => row.gateEventId === 'bottleneck' && row.verb === 'verify');
    assert.deepEqual(verified.adjustment, { effect, basis, expected });
    assert.deepEqual(verified.throughput, { before: seed, after: seed + seed, windowMs });
    assert.equal(verified.outcome, 'ok');
    assert.equal(verified.graphRevision, 2); // Initial revision 1 plus one applied edit.
    const applied = ledger().find(row => row.gateEventId === 'bottleneck' && row.verb === 'apply');
    assert.deepEqual(applied.adjustment.expected, expected); // Expectation exists before measuring the result.
    assert.equal(applied.throughput, undefined);

    const flatState: ArgMutationState = { graphRevision: 1, effectiveCap: 2 };
    const flat = await tick('no-gain', flatState, effect, false);
    assert.ok(flat.graphRun.path.includes('rollback'));
    const failed = ledger().find(row => row.gateEventId === 'no-gain' && row.verb === 'verify');
    assert.equal(failed.outcome, 'fail');
    assert.deepEqual(failed.throughput, { before: seed, after: seed, windowMs });
    const restored = ledger().find(row => row.gateEventId === 'no-gain' && row.verb === 'rollback');
    assert.deepEqual(restored.adjustment, { effect, basis, expected });
    assert.equal(restored.graphRevision, 1);
    assert.equal(restored.outcome, 'ok');
    assert.deepEqual(flatState.adaptiveNodeAdjustments, []);
    assert.deepEqual(JSON.parse(readFileSync(paused.statePath, 'utf8')).adaptiveNodeAdjustments, []);

    // Cloning cycle rewires dispatch -> clone -> dispatch: the real supervisor must reject it.
    const cycleState: ArgMutationState = { graphRevision: 1, effectiveCap: 2 };
    const cycleEffect = { ...effect, sourceNodeId: 'cycle' };
    const durableBeforeCycle = readFileSync(paused.statePath, 'utf8');
    const graphBeforeCycle = readFileSync(target, 'utf8');
    const cycle = await tick('cycle', cycleState, cycleEffect, false);
    assert.equal(cycle.graphRun.path.at(-1), 'failed');
    const rejected = ledger().find(row => row.gateEventId === 'cycle' && row.verb === 'apply');
    assert.equal(rejected.outcome, 'fail');
    assert.match(rejected.evidence, /ARG adjustment introduces a cycle/);
    assert.deepEqual(rejected.adjustment, { effect: cycleEffect, basis, expected });
    assert.equal(rejected.graphRevision, 1);
    assert.deepEqual(cycleState, { graphRevision: 1, effectiveCap: 2 });
    assert.equal(readFileSync(paused.statePath, 'utf8'), durableBeforeCycle);
    assert.equal(readFileSync(target, 'utf8'), graphBeforeCycle);
    return { ok: true as const };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// Process lifecycle edges are n/a: this scene uses in-process graph handlers only.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-ARG-DECISION-LEDGER-PROOF',
  title: 'Adjustment ledger retains basis, expectation, measured result and rollback',
  run: ({ seed }) => runDecisionLedgerScene(seed),
}];
