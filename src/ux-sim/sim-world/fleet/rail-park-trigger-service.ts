// RAIL-PARK-SERVICE-ADAPTERS-3 — An in-flight trigger retains its consumption identity through rail parking.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  bindInFlightTriggerToLedger,
  reconcileInFlightTriggerReceipt,
  type RailParkReceipt,
} from '../../../kit/stage-ledger/rail-service-adapters.js';
import { listGraphTriggerDispatchBindings, registerGraphTriggerDispatchBinding } from '../../../loops/graph-trigger-dispatch-lease.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import {
  listFires,
  openTriggerRegistry,
  readTriggerDecl,
  registerTrigger,
  tickTriggers,
  type TriggerTickDeps,
} from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const AGENT_ID = 'park-trigger-agent';
const TRIGGER_AT = '2026-12-08T11:26:10.000Z';
const EXPECTED_WINDOW = '2026-12-08T11:26:00.000Z';
const EXPECTED_CHECKPOINT = `trigger-ledger:${AGENT_ID}/${EXPECTED_WINDOW}#1`;
const SEEDED_WORK_ID = 'trigger-work-42';

function setupFakeAgentTrigger(root: string): { shimRelPath: string; stateRoot: string; seatState: string } {
  const agentDir = join(root, 'graphs', 'loop-agents', AGENT_ID);
  const triggerDir = join(root, 'graphs', 'triggers');
  const stateRoot = join(root, 'state');
  const seatState = join(root, 'seat');
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(triggerDir, { recursive: true });
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(seatState, { recursive: true });

  writeFileSync(join(agentDir, 'agent.yaml'), `identity:
  id: ${AGENT_ID}
card:
  name: Park Trigger Agent
  fallback_seat: OP
manifest:
  description: isolated rail-park trigger agent
wake:
  owner: OP
  goal:
    kind: file-mtime
    path: '{stateRoot}/loop-agents/${AGENT_ID}/last-tick.json'
  trigger:
    condition:
      predicate:
        kind: event
        ledger: '{stateRoot}/loops/trigger-events.jsonl'
        match:
          topic: rail.park.work
      cooldown_min: 0
      on_max_wait: card
`);

  const shimRelPath = `graphs/triggers/${AGENT_ID}.yaml`;
  writeFileSync(join(root, shimRelPath), `graph_id: ${AGENT_ID}
version: 1
loop:
  from_agent: ${AGENT_ID}
entry_node: tick
terminal_nodes: [done]
nodes:
  - { node_id: tick, kind: agent }
edges: []
`);
  return { shimRelPath, stateRoot, seatState };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-PARK-TRIGGER-SERVICE',
    title: 'An in-flight trigger retains its consumption identity through rail parking',
    async run(ctx) {
      const { shimRelPath, stateRoot, seatState } = setupFakeAgentTrigger(ctx.universeRoot);
      const now = new Date(TRIGGER_AT);
      const decl = readTriggerDecl(shimRelPath, ctx.universeRoot);
      appendTriggerEvent(triggerEventLedgerPath(stateRoot), 'rail.park.work', { item: 'park-1' }, now);

      const timeouts = loadRunTimeoutPolicy();
      const baseProbes = defaultConditionProbes();
      const tickDeps: TriggerTickDeps = {
        now: () => now,
        runGraph: async () => ({ status: 'done', runId: 'unused' }),
        postCard: async () => 'card-1',
        scheduleAction: async () => {},
        vars: { seatState, stateRoot },
        probes: { ...baseProbes, now: () => now },
        launcher: {
          root: ctx.universeRoot,
          timeouts,
          start: async () => ({ pid: 4242, pidStartedAt: TRIGGER_AT }),
          alive: () => true,
          stop: () => 'stopped',
          ledgerStatus: () => 'running',
        },
      };

      const db1 = openTriggerRegistry(stateRoot, ctx.universeRoot);
      let firstFireRunId = '';
      try {
        registerTrigger(db1, decl, { now, packageRoot: ctx.universeRoot });
        await tickTriggers(db1, tickDeps);
        firstFireRunId = listFires(db1, AGENT_ID)[0]?.runId ?? '';
      } finally {
        db1.close();
      }

      // Park the in-flight trigger fire against the stored consumption ledger, then reload after a simulated rail swap.
      const firstPark = bindInFlightTriggerToLedger({
        stateRoot, graphId: AGENT_ID, window: EXPECTED_WINDOW, startedVersion: 'release-a',
      });
      const db2 = openTriggerRegistry(stateRoot, ctx.universeRoot);
      let secondTickFires = 0;
      let secondTickDispatches = 0;
      try {
        await tickTriggers(db2, tickDeps);
        secondTickFires = listFires(db2, AGENT_ID).length;
        secondTickDispatches = listGraphTriggerDispatchBindings(AGENT_ID, { registryRoot: stateRoot }).length;
      } finally {
        db2.close();
      }
      const rebind = bindInFlightTriggerToLedger({
        stateRoot, graphId: AGENT_ID, window: EXPECTED_WINDOW, startedVersion: 'release-a',
      });

      const resumeReceipt: RailParkReceipt = {
        schema: 'rail-park@1',
        service: 'agent-trigger',
        workId: firstPark.work.workId,
        startedVersion: 'release-a',
        epoch: 0,
        checkpointRef: EXPECTED_CHECKPOINT,
        kind: 'resume',
      };
      const resumed = reconcileInFlightTriggerReceipt({ stateRoot, graphId: AGENT_ID, window: EXPECTED_WINDOW }, resumeReceipt);
      const replay = reconcileInFlightTriggerReceipt({ stateRoot, graphId: AGENT_ID, window: EXPECTED_WINDOW }, { ...resumeReceipt });
      const mismatch = reconcileInFlightTriggerReceipt(
        { stateRoot, graphId: AGENT_ID, window: EXPECTED_WINDOW },
        { ...resumeReceipt, workId: 'replacement-work-id' },
      );

      // Verify deterministic literal workId preservation on a seeded stored consumption entry too.
      const seededState = join(ctx.universeRoot, 'seeded-state');
      const seededDb = openTriggerRegistry(seededState, ctx.universeRoot);
      try {
        registerTrigger(seededDb, decl, { now, packageRoot: ctx.universeRoot });
        seededDb.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, run_id, updated_at, cause)
          VALUES (?, ?, 'live', 'running', 1, ?, ?, 'predicate')`).run(AGENT_ID, EXPECTED_WINDOW, SEEDED_WORK_ID, TRIGGER_AT);
        registerGraphTriggerDispatchBinding(
          { triggerId: `condition:${AGENT_ID}`, dedupeKey: `${EXPECTED_WINDOW}#1`, graphId: AGENT_ID },
          { registryRoot: seededState, stateRoot: seededState, createRunId: () => SEEDED_WORK_ID },
        );
      } finally {
        seededDb.close();
      }
      const seededPark = bindInFlightTriggerToLedger({
        stateRoot: seededState, graphId: AGENT_ID, window: EXPECTED_WINDOW, startedVersion: 'release-a',
      });
      const seededResume = reconcileInFlightTriggerReceipt(
        { stateRoot: seededState, graphId: AGENT_ID, window: EXPECTED_WINDOW },
        {
          schema: 'rail-park@1',
          service: 'agent-trigger',
          workId: SEEDED_WORK_ID,
          startedVersion: 'release-a',
          epoch: 0,
          checkpointRef: EXPECTED_CHECKPOINT,
          kind: 'resume',
        },
      );
      const seededReplay = reconcileInFlightTriggerReceipt(
        { stateRoot: seededState, graphId: AGENT_ID, window: EXPECTED_WINDOW },
        {
          schema: 'rail-park@1',
          service: 'agent-trigger',
          workId: SEEDED_WORK_ID,
          startedVersion: 'release-a',
          epoch: 0,
          checkpointRef: EXPECTED_CHECKPOINT,
          kind: 'resume',
        },
      );

      const observed = {
        loopAgent: decl.loopAgent ?? null,
        boundSameAsFire: Boolean(firstFireRunId) && firstPark.work.workId === firstFireRunId,
        parkCreated: firstPark.created,
        parkState: firstPark.work.state,
        checkpointRef: firstPark.work.checkpointRef,
        fireStatus: firstPark.ledger.fireStatus,
        rebindCreated: rebind.created,
        rebindPreservedId: rebind.work.workId === firstPark.work.workId,
        secondTickFires,
        secondTickDispatches,
        resumeEffect: resumed.effect,
        resumeState: resumed.work.state,
        resumeEpoch: resumed.work.epoch,
        resumePreservedId: resumed.work.workId === firstPark.work.workId,
        replayEffect: replay.effect,
        replayEpoch: replay.work.epoch,
        replayFireCount: replay.ledger.fireCount,
        replayDispatchCount: replay.ledger.dispatchCount,
        mismatchEffect: mismatch.effect,
        seededParkWorkId: seededPark.work.workId,
        seededResumeWorkId: seededResume.work.workId,
        seededResumeEffect: seededResume.effect,
        seededReplayWorkId: seededReplay.work.workId,
        seededReplayEffect: seededReplay.effect,
      };
      const expected = {
        loopAgent: AGENT_ID,
        boundSameAsFire: true,
        parkCreated: true,
        parkState: 'parked',
        checkpointRef: EXPECTED_CHECKPOINT,
        fireStatus: 'running',
        rebindCreated: false,
        rebindPreservedId: true,
        secondTickFires: 1,
        secondTickDispatches: 1,
        resumeEffect: 'applied',
        resumeState: 'resumed',
        resumeEpoch: 1,
        resumePreservedId: true,
        replayEffect: 'duplicate',
        replayEpoch: 1,
        replayFireCount: 1,
        replayDispatchCount: 1,
        mismatchEffect: 'mismatch',
        seededParkWorkId: SEEDED_WORK_ID,
        seededResumeWorkId: SEEDED_WORK_ID,
        seededResumeEffect: 'applied',
        seededReplayWorkId: SEEDED_WORK_ID,
        seededReplayEffect: 'duplicate',
      };
      ctx.recorder.event('rail-park.trigger-service', observed);
      if (!isDeepStrictEqual(observed, expected)) {
        return { ok: false, diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
      }
      return { ok: true };
    },
  },
];
