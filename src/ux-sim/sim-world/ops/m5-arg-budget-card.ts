// M5-ARG-BUDGET-CARD — Display ARG budget cap as one card in the interface
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ArgNodeAdjustment } from '../../../graph-runner/arg-node-adjustment.js';
import { runArgSupervisorTick, type ArgMutationState } from '../../../graph-runner/arg-supervisor.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { handleTaskCardsGet } from '../../../nexus/api/task-cards-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SINGLE_VISIT = 1;
const POLICY_MAX_ADDED_NODES = 1;
const POLICY_VERIFY_WINDOW_MS = 1200000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-ARG-BUDGET-CARD',
    title: 'Display ARG budget cap as one card in the interface',
    async run(ctx) {
      try {
        const root = ctx.universeRoot;
        const seed = ctx.seed % 2 === 0 ? 2 : 1;
        const loop = join(root, 'loop');
        mkdirSync(loop, { recursive: true });
        const release = resolve(import.meta.dir, '../../../../graphs/release');
        for (const name of ['supervisor.yaml', 'recipes.yaml']) {
          copyFileSync(join(release, 'rla', name), join(loop, name));
        }
        for (const name of ['release-edge-vocabulary.yaml', 'macrophage-subscriber.yaml']) {
          copyFileSync(join(release, name), join(root, name));
        }
        writeFileSync(join(root, 'recipes.yaml'), '{}');

        const target = join(root, 'work.yaml');
        const loopPath = join(loop, 'loop.yaml');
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
  - { node_id: dispatch, kind: gate, recipe: 'handler:dispatch', max_visits: ${SINGLE_VISIT} }
  - { node_id: slow, kind: gate, recipe: 'handler:slow', max_visits: ${SINGLE_VISIT} }
  - { node_id: batch, kind: gate, recipe: 'handler:batch', max_visits: ${SINGLE_VISIT} }
  - { node_id: done, kind: gate, recipe: none, max_visits: ${SINGLE_VISIT} }
edges:
  - { from: dispatch, on: outcome, map: { ok: slow } }
  - { from: slow, on: outcome, map: { ok: done } }
  - { from: batch, on: outcome, map: { ok: done } }
`);

        let completed = 0;
        let blocked = false;
        const deps = {
          root,
          inProcessHandlers: {
            dispatch: () => ({ ok: !blocked, outcome: blocked ? 'fail' : 'ok' }),
            slow: () => { completed += seed; return { ok: true, outcome: 'ok' }; },
            batch: () => { completed += seed + seed; return { ok: true, outcome: 'ok' }; },
          },
        };
        await runGraph(target, { deps });
        const before = completed;
        blocked = true;
        const paused = await runGraph(target, { deps });
        assert.equal(paused.status, 'failed');
        blocked = false;
        completed = 0;

        const baseEffect: ArgNodeAdjustment = {
          kind: 'clone-node',
          nodeId: `extra-worker-${seed}`,
          sourceNodeId: 'batch',
          from: 'dispatch',
          on: 'ok',
          previousTo: 'slow',
          rationale: 'Queued work can use the declared batch recipe',
        };
        const state: ArgMutationState = { graphRevision: 1, effectiveCap: 2 };
        const ok = () => ({ outcome: 'ok' as const, evidence: 'synthetic bottleneck' });

        const tick = (event: string, edit: ArgNodeAdjustment) => runArgSupervisorTick({
          root,
          loopPath,
          targetGraphId: 'work',
          targetRunId: paused.runId,
          gateEventId: event,
          graphRevision: state.graphRevision!,
          operation: 'add-node',
          mutableState: state,
          eventTriggerRoot: root,
          ports: {
            observe: ok,
            propose: () => ({ ...ok(), effect: edit }),
            validate: ok,
            persist: () => {
              const saved = JSON.parse(readFileSync(paused.statePath, 'utf8'));
              writeFileSync(paused.statePath, JSON.stringify({ ...saved, ...state }));
            },
            verify: async ({ signal }) => {
              const resumed = await runGraph(target, { resumeRunId: paused.runId, fromNodeId: 'dispatch', deps, signal });
              assert.equal(resumed.status, 'done');
              return { ...ok(), throughput: { before, after: completed, windowMs: POLICY_VERIFY_WINDOW_MS } };
            },
          },
        });

        const first = await tick('bottleneck', baseEffect);
        assert.equal(first.graphRun.path.at(-1), 'done');

        const capped1 = await tick('budget-1', { ...baseEffect, nodeId: `over-budget-a-${seed}` });
        assert.equal(capped1.resultType, 'input_required');
        assert.equal(capped1.inputRequests?.[0]?.kind, 'approval');
        assert.ok(capped1.inputRequests?.[0]?.prompt.includes(`cap ${POLICY_MAX_ADDED_NODES} added nodes`));
        const cardId = capped1.requestState?.budgetCardId;
        assert.equal(typeof cardId, 'string');

        const capped2 = await tick('budget-2', { ...baseEffect, nodeId: `over-budget-b-${seed}` });
        assert.equal(capped2.resultType, 'input_required');
        assert.equal(capped2.requestState?.budgetCardId, cardId);

        const listRes = handleTaskCardsGet('/v1/task-cards', root);
        assert.equal(listRes.status, 200);
        const listBody = await listRes.json() as {
          cards: Array<{ id: string; status: string; title: string; sections: Array<{ key: string; content: string }> }>;
        };
        assert.equal(listBody.cards.length, 1);
        const card = listBody.cards[0]!;
        assert.equal(card.id, cardId);
        assert.equal(card.status, 'open');
        assert.equal(card.title, `ARG budget cap reached (1/${POLICY_MAX_ADDED_NODES} added nodes) for work`);
        assert.deepEqual(card.sections.map(s => s.key), ['incidents:arg-budget:budget-1', 'incidents:arg-budget:budget-2']);
        assert.equal(JSON.parse(card.sections[0]!.content).budgetCap, POLICY_MAX_ADDED_NODES);

        const detailRes = handleTaskCardsGet(`/v1/task-cards/${card.id}`, root);
        assert.equal(detailRes.status, 200);
        const detailBody = await detailRes.json() as { card: { id: string; title: string } };
        assert.equal(detailBody.card.title, `ARG budget cap reached (1/${POLICY_MAX_ADDED_NODES} added nodes) for work`);

        ctx.recorder.event('arg.budget-card', {
          cardCount: listBody.cards.length,
          cardId: card.id,
          budgetCap: POLICY_MAX_ADDED_NODES,
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 0, costUsd: 0 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error));
      }
    },
  },
];
