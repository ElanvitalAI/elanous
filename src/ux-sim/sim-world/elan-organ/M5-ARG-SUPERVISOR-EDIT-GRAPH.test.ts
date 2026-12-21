import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runArgSupervisorTick, type ArgMutationState } from '../../../graph-runner/arg-supervisor.js';
import { argAdjustmentPolicy, type ArgNodeAdjustment } from '../../../graph-runner/arg-node-adjustment.js';
import { runGraph } from '../../../graph-runner/runner.js';

const singleVisit = 1; // 출처: graphs/release/rla/supervisor.yaml single-visit node contract.

// One scene, two seeds (goal-contract proof_budget); all effects enter the production supervisor.
for (const seed of [1, 2]) test(`M5-ARG-SUPERVISOR-EDIT-GRAPH seed=${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'arg-edit-'));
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
    const ok = () => ({ outcome: 'ok' as const, evidence: 'synthetic bottleneck' });
    const effect: ArgNodeAdjustment = { kind: 'clone-node', nodeId: 'extra-worker', sourceNodeId: 'batch',
      from: 'dispatch', on: 'ok', previousTo: 'slow', rationale: 'Queued work can use the declared batch recipe' };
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
    expect(paused.status).toBe('failed');
    blocked = false;
    completed = 0;
    const state: ArgMutationState = { graphRevision: 1, effectiveCap: 2 }; // ARG initial revision / cap L2 contract.
    const tick = (event: string, mutableState: ArgMutationState, edit = effect, gain = true) => runArgSupervisorTick({
      root, loopPath, targetGraphId: 'work', targetRunId: paused.runId, gateEventId: event,
      graphRevision: mutableState.graphRevision!, operation: 'add-node', mutableState, eventTriggerRoot: root,
      ports: { observe: ok, propose: () => ({ ...ok(), effect: edit }), validate: ok,
        persist: () => {
          const saved = JSON.parse(readFileSync(paused.statePath, 'utf8'));
          writeFileSync(paused.statePath, JSON.stringify({ ...saved, ...mutableState }));
        },
        verify: async ({ signal }) => {
          if (gain) {
            const resumed = await runGraph(target, { resumeRunId: paused.runId, fromNodeId: 'dispatch', deps, signal });
            expect(resumed.status).toBe('done');
            expect(resumed.path).toContain('extra-worker');
            expect(resumed.path).not.toContain('slow');
          }
          return { ...ok(), throughput: { before, after: gain ? completed : before, windowMs } };
        },
      },
    });
    const result = await tick('bottleneck', state);
    expect(result.graphRun.path.at(-1)).toBe('done');
    expect(completed).toBe(seed + seed);
    expect(state.adaptiveNodeAdjustments).toEqual([effect]);
    const rows = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.some(row => row.verb === 'apply' && row.outcome === 'ok')).toBe(true);
    expect(rows.some(row => row.verb === 'verify' && row.evidence.includes(`throughput ${before} -> ${completed}`))).toBe(true);
    const capped = await tick('budget', state, { ...effect, nodeId: 'over-budget' });
    expect(capped.resultType).toBe('input_required');
    expect(capped.inputRequests?.length).toBeGreaterThan(0);
    const fresh = (): ArgMutationState => ({ graphRevision: 1, effectiveCap: 2 }); // Initial ARG state / cap L2.
    const cycleState = fresh();
    const cycle = await tick('cycle', cycleState, { ...effect, sourceNodeId: 'cycle' });
    expect(cycle.graphRun.path.at(-1)).toBe('failed');
    expect(cycleState.adaptiveNodeAdjustments ?? []).toEqual([]);
    const flatState = fresh();
    const flat = await tick('no-gain', flatState, effect, false);
    expect(flat.graphRun.path).toContain('rollback');
    expect(flatState).toMatchObject({ graphRevision: 1, adaptiveNodeAdjustments: [] });
    expect(JSON.parse(readFileSync(paused.statePath, 'utf8')).adaptiveNodeAdjustments).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
