import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runArgSupervisorTick, type ArgMutationState } from '../../../graph-runner/arg-supervisor.js';
import { argAdjustmentPolicy, type ArgNodeAdjustment } from '../../../graph-runner/arg-node-adjustment.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldScenarios as ab } from '../supervisors/GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF.js';
import { runDecisionLedgerScene } from '../supervisors/GOAL-M5-ARG-DECISION-LEDGER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

async function guardEdges(root: string, seed: number) {
  const loop = join(root, 'loop');
  mkdirSync(loop, { recursive: true });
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
  - { node_id: dispatch, kind: gate, recipe: 'handler:dispatch', max_visits: 1 }
  - { node_id: slow, kind: gate, recipe: 'handler:slow', max_visits: 1 }
  - { node_id: batch, kind: gate, recipe: 'handler:batch', max_visits: 1 }
  - { node_id: cycle, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: dispatch, on: outcome, map: { ok: slow } }
  - { from: slow, on: outcome, map: { ok: done } }
  - { from: batch, on: outcome, map: { ok: done } }
  - { from: cycle, on: outcome, map: { ok: dispatch } }
`);
  let blocked = true, completed = 0;
  const deps = { root, inProcessHandlers: {
    dispatch: () => ({ ok: !blocked, outcome: blocked ? 'fail' : 'ok' }),
    slow: () => ({ ok: true, outcome: 'ok' }),
    batch: () => { completed++; return { ok: true, outcome: 'ok' }; },
  } };
  const paused = await runGraph(target, { deps, quiet: true });
  assert.equal(paused.status, 'failed');
  blocked = false;
  const effect: ArgNodeAdjustment = { kind: 'clone-node', nodeId: `extra-worker-${seed}`, sourceNodeId: 'batch', from: 'dispatch', on: 'ok', previousTo: 'slow', rationale: 'Use available batch capacity' };
  const ok = () => ({ outcome: 'ok' as const, evidence: 'Synthetic bottleneck' });
  const tick = (event: string, state: ArgMutationState, edit: ArgNodeAdjustment) => runArgSupervisorTick({
    root, loopPath, targetGraphId: 'work', targetRunId: paused.runId, gateEventId: event,
    graphRevision: state.graphRevision!, operation: 'add-node', mutableState: state, eventTriggerRoot: root,
    ports: { observe: ok, propose: () => ({ ...ok(), effect: edit }), validate: ok,
      persist: () => {
        const saved = JSON.parse(readFileSync(paused.statePath, 'utf8'));
        writeFileSync(paused.statePath, JSON.stringify({ ...saved, ...state }));
      },
      verify: async ({ signal }) => {
        const resumed = await runGraph(target, { resumeRunId: paused.runId, fromNodeId: 'dispatch', deps, signal, quiet: true });
        assert.equal(resumed.status, 'done');
        return { ...ok(), throughput: { before: 0, after: completed, windowMs: argAdjustmentPolicy().verifyWindowMs } };
      },
    },
  });
  const cycleState: ArgMutationState = { graphRevision: 1, effectiveCap: 2 };
  const cycle = await tick('cycle', cycleState, { ...effect, sourceNodeId: 'cycle' });
  assert.equal(cycle.graphRun.path.at(-1), 'failed');
  assert.deepEqual(cycleState.adaptiveNodeAdjustments ?? [], []);
  const state: ArgMutationState = { graphRevision: 1, effectiveCap: 2 };
  const applied = await tick('bottleneck', state, effect);
  assert.equal(applied.graphRun.path.at(-1), 'done');
  const capped = await tick('budget', state, { ...effect, nodeId: `over-budget-${seed}` });
  assert.equal(capped.resultType, 'input_required');
  assert.ok(capped.inputRequests && capped.inputRequests.length > 0);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ARG-AB-GRAPH-VARIANT',
  title: 'Graph variant comparison and adjustment safeguards',
  async run(ctx) {
    try {
      for (const index of [0, 3]) {
        const universeRoot = join(ctx.universeRoot, `ab-${index}`);
        mkdirSync(universeRoot, { recursive: true });
        const result = await ab[index]!.run({ ...ctx, universeRoot });
        if (!result.ok) return result;
      }
      assert.equal(argAdjustmentPolicy().verifyWindowMs, 20 * 60 * 1000);
      await runDecisionLedgerScene(ctx.seed);
      await guardEdges(join(ctx.universeRoot, 'guards'), ctx.seed);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Graph variant proof failed', diff: String(error) };
    }
  },
}];
