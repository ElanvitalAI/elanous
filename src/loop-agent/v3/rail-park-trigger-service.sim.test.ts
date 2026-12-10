import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  bindInFlightTriggerToLedger,
  readRailParkWork,
  railParkWorkPath,
  reconcileInFlightTriggerReceipt,
  type RailParkReceipt,
} from '../../kit/stage-ledger/rail-service-adapters.js';
import { listGraphTriggerDispatchBindings, registerGraphTriggerDispatchBinding } from '../../loops/graph-trigger-dispatch-lease.js';
import { defaultConditionProbes } from '../../loops/trigger-conditions.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../loops/trigger-events.js';
import { loadRunTimeoutPolicy } from '../../loops/trigger-launch.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../loops/trigger-registry.js';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';
import { agentTriggerLoop, agentWakeSignal } from './agent-trigger.js';

const REPO = resolve(import.meta.dir, '../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const EXPECT_FILE = join(PACK_ROOT, 'expect/fleet/rail-park-trigger-service.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function writeAgentTriggerFiles(root: string, id: string, predicateYaml: string): { shimRelPath: string; stateRoot: string; seatState: string } {
  const agentDir = join(root, 'graphs', 'loop-agents', id);
  const triggerDir = join(root, 'graphs', 'triggers');
  const stateRoot = join(root, 'state');
  const seatState = join(root, 'seat');
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(triggerDir, { recursive: true });
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(seatState, { recursive: true });
  writeFileSync(join(agentDir, 'agent.yaml'), `identity:
  id: ${id}
card:
  name: Park Trigger Agent
  fallback_seat: OP
manifest:
  description: isolated test trigger agent
wake:
  owner: OP
  goal:
    kind: file-mtime
    path: '{stateRoot}/loop-agents/${id}/last-tick.json'
  trigger:
    condition:
${predicateYaml}
      cooldown_min: 0
      on_max_wait: card
`);
  const shimRelPath = `graphs/triggers/${id}.yaml`;
  writeFileSync(join(root, shimRelPath), `graph_id: ${id}
version: 1
loop:
  from_agent: ${id}
entry_node: tick
terminal_nodes: [done]
nodes:
  - { node_id: tick, kind: agent }
edges: []
`);
  return { shimRelPath, stateRoot, seatState };
}

describe('RAIL-PARK-SERVICE-ADAPTERS-3 in-flight trigger consumption binding', () => {
  test('agent-trigger entrance attaches wake signal and binds in-flight fires without double consumption', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rail-park-trigger-'));
    temps.push(dir);

    const tabTrigger = writeAgentTriggerFiles(dir, 'tab-wake-agent', `      predicate:
        kind: state-changed
        parts:
          - { file: '{stateRoot}/loop-agents/tab-wake-agent/input.json' }`);
    const built = agentTriggerLoop(join(dir, tabTrigger.shimRelPath), 'tab-wake-agent') as {
      trigger: { condition: { predicate: { parts: Array<{ file?: string }> } } };
    };
    expect(built.trigger.condition.predicate.parts.map(p => p.file)).toContain(agentWakeSignal('tab-wake-agent'));

    const id = 'park-trigger-agent';
    const { shimRelPath, stateRoot, seatState } = writeAgentTriggerFiles(dir, id, `      predicate:
        kind: event
        ledger: '{stateRoot}/loops/trigger-events.jsonl'
        match:
          topic: rail.park.work`);
    const now = new Date('2026-12-08T11:26:10.000Z');
    const window = '2026-12-08T11:26:00.000Z';
    const decl = readTriggerDecl(shimRelPath, dir);
    expect(decl.loopAgent).toBe(id);

    appendTriggerEvent(triggerEventLedgerPath(stateRoot), 'rail.park.work', { work: 'w-1' }, now);
    const timeouts = loadRunTimeoutPolicy();
    const baseProbes = defaultConditionProbes();
    const deps: TriggerTickDeps = {
      now: () => now,
      runGraph: async () => ({ status: 'done', runId: 'unused' }),
      postCard: async () => 'card-1',
      scheduleAction: async () => {},
      vars: { seatState, stateRoot },
      probes: { ...baseProbes, now: () => now },
      launcher: {
        root: dir,
        timeouts,
        start: async () => ({ pid: 4242, pidStartedAt: '2026-12-08T11:26:10.000Z' }),
        alive: () => true,
        stop: () => 'stopped',
        ledgerStatus: () => 'running',
      },
    };

    const db1 = openTriggerRegistry(stateRoot, dir);
    let fireRunId = '';
    try {
      registerTrigger(db1, decl, { now, packageRoot: dir });
      await tickTriggers(db1, deps);
      fireRunId = listFires(db1, id)[0]!.runId!;
    } finally {
      db1.close();
    }
    expect(fireRunId.length).toBeGreaterThan(0);

    const parked = bindInFlightTriggerToLedger({ stateRoot, graphId: id, window, startedVersion: 'release-a' });
    expect(parked.created).toBe(true);
    expect(parked.work).toEqual({
      schema: 'rail-park@1',
      service: 'agent-trigger',
      workId: fireRunId,
      startedVersion: 'release-a',
      epoch: 0,
      checkpointRef: `trigger-ledger:${id}/${window}#1`,
      state: 'parked',
      receipt: null,
    });

    // Reload registry after rail restart and re-tick with the same event present: must not consume again.
    const db2 = openTriggerRegistry(stateRoot, dir);
    try {
      await tickTriggers(db2, deps);
      expect(listFires(db2, id)).toHaveLength(1);
      expect(listGraphTriggerDispatchBindings(id, { registryRoot: stateRoot })).toHaveLength(1);
    } finally {
      db2.close();
    }

    const rebound = bindInFlightTriggerToLedger({ stateRoot, graphId: id, window, startedVersion: 'release-a' });
    expect(rebound.created).toBe(false);
    expect(rebound.work.workId).toBe(fireRunId);

    const receipt: RailParkReceipt = {
      schema: 'rail-park@1',
      service: 'agent-trigger',
      workId: fireRunId,
      startedVersion: 'release-a',
      epoch: 0,
      checkpointRef: `trigger-ledger:${id}/${window}#1`,
      kind: 'resume',
    };
    const resumed = reconcileInFlightTriggerReceipt({ stateRoot, graphId: id, window }, receipt);
    expect(resumed.effect).toBe('applied');
    expect(resumed.work).toMatchObject({ workId: fireRunId, state: 'resumed', epoch: 1 });

    const replay = reconcileInFlightTriggerReceipt({ stateRoot, graphId: id, window }, { ...receipt });
    expect(replay.effect).toBe('duplicate');
    expect(replay.work.workId).toBe(fireRunId);
    expect(replay.ledger).toMatchObject({ fireCount: 1, dispatchCount: 1 });
    expect(readRailParkWork(railParkWorkPath(stateRoot, 'agent-trigger', fireRunId))).toEqual(resumed.work);

    expect(reconcileInFlightTriggerReceipt(
      { stateRoot, graphId: id, window },
      { ...receipt, kind: 'requeue' },
    ).effect).toBe('conflict');
  });

  test('refuses unbound triggers and preserves literal work IDs across requeue and terminal reconciliation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rail-park-trigger-seeded-'));
    temps.push(dir);
    const { shimRelPath, stateRoot } = writeAgentTriggerFiles(dir, 'seeded-trigger', `      predicate:
        kind: event
        ledger: '{stateRoot}/loops/trigger-events.jsonl'
        match:
          topic: rail.park.work`);
    const now = new Date('2026-12-08T11:26:10.000Z');
    const window = '2026-12-08T11:26:00.000Z';
    const decl = readTriggerDecl(shimRelPath, dir);

    const db = openTriggerRegistry(stateRoot, dir);
    try {
      registerTrigger(db, decl, { now, packageRoot: dir });
      expect(() => bindInFlightTriggerToLedger({
        stateRoot, graphId: 'seeded-trigger', window, startedVersion: 'release-a',
      })).toThrow(/no stored trigger dispatch binding/);

      db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, run_id, updated_at, cause)
        VALUES (?, ?, 'live', 'running', 1, ?, ?, 'predicate')`)
        .run('seeded-trigger', window, 'trigger-work-42', now.toISOString());
      registerGraphTriggerDispatchBinding(
        { triggerId: 'condition:seeded-trigger', dedupeKey: `${window}#1`, graphId: 'seeded-trigger' },
        { registryRoot: stateRoot, stateRoot, createRunId: () => 'trigger-work-42' },
      );
    } finally {
      db.close();
    }

    const bound = bindInFlightTriggerToLedger({
      stateRoot, graphId: 'seeded-trigger', window, startedVersion: 'release-a',
    });
    expect(bound.work.workId).toBe('trigger-work-42');
    const terminal = reconcileInFlightTriggerReceipt(
      { stateRoot, graphId: 'seeded-trigger', window },
      {
        schema: 'rail-park@1',
        service: 'agent-trigger',
        workId: 'trigger-work-42',
        startedVersion: 'release-a',
        epoch: 0,
        checkpointRef: `trigger-ledger:seeded-trigger/${window}#1`,
        kind: 'terminal',
        resultRef: 'results/trigger-work-42',
      },
    );
    expect(terminal.effect).toBe('applied');
    expect(terminal.work.workId).toBe('trigger-work-42');
    expect(reconcileInFlightTriggerReceipt(
      { stateRoot, graphId: 'seeded-trigger', window },
      {
        schema: 'rail-park@1',
        service: 'agent-trigger',
        workId: 'trigger-work-42',
        startedVersion: 'release-a',
        epoch: 0,
        checkpointRef: `trigger-ledger:seeded-trigger/${window}#1`,
        kind: 'requeue',
      },
    ).effect).toBe('conflict');
  });

  for (const seed of [1, 2, 3, 4, 5]) { // 출처: SimWorld 5-seed both-engine conformance
    test(`sim scene fleet/RAIL-PARK-TRIGGER-SERVICE seed ${seed} passes on both engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-rail-park-trigger-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'fleet',
        packRoot: PACK_ROOT,
        only: 'RAIL-PARK-TRIGGER-SERVICE',
        seed,
        engine: 'both',
        expectFile: EXPECT_FILE,
        expectBaseFile: null,
        runDir,
      });
      for (const row of out.rows) if (row.actual !== 'pass') throw new Error(JSON.stringify(row));
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }
});
