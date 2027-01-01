// FAIL-STRUCT-BD4828B3ACF1E576F60D-99 — Fleet placement stays above target with running work and free hosts.
// Drives queueSignals, stageSlotsTick, liveFleetSlots, liveStageVerification, nodeExecution, nodePlace, and catchTick against fake devices in ctx.universeRoot.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { nodeExecution, nodePlace, readLedger, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { fleetSlotsFrom, stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { fleetInflight, liveFleetSlots, liveStageSlotsPolicy, stageSlotsSnapshotPath, writeStageSlotsSnapshot } from '../../../kit/stage-slots/live.js';
import { queueSignals } from '../../../kit/stage-slots/queues.js';
import { liveStageVerification } from '../../../kit/stage-slots/verify-demand.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { missionFact } from '../supervisors/GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function seedUniverse(root: string, now: Date, freeHosts: string[]) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const doneAt = new Date(now.getTime() - 20 * 60_000).toISOString();
  const placedAt = new Date(now.getTime() - 40 * 60_000).toISOString();
  const waitAt = new Date(now.getTime() - 2 * 60_000).toISOString();
  const template = rig(join(root, '_template'), 'SEED-0', () => false);
  const baseGoal = readLedger(template.d(now)).goals['SEED-0']!;
  const goals: Record<string, GoalRow> = {};
  for (let i = 0; i < 22; i++) {
    const id = `DONE-${i}`;
    goals[id] = { ...baseGoal, id, status: 'done', at: doneAt, progressAt: doneAt };
  }
  const runningIds: string[] = [];
  for (let i = 0; i < 5; i++) {
    const id = `RUN-${i}`;
    runningIds.push(id);
    goals[id] = { ...baseGoal, id, status: 'placed', batch: 'running-batch', host: 'busy-host', at: placedAt, progressAt: placedAt };
  }
  for (let i = 0; i < 3; i++) {
    const id = `WAIT-${i}`;
    goals[id] = { ...baseGoal, id, status: 'verified', at: waitAt, progressAt: waitAt, isolationLevel: 'L3', files: [] };
  }
  const ledger: Ledger = {
    goals,
    batches: {
      'running-batch': {
        id: 'running-batch', host: 'busy-host', goals: runningIds, at: placedAt, state: 'placed',
        account: null, executionPath: 'capsule', hostClass: 'local',
      },
    },
    pregates: {},
  };
  writeJsonAtomic(join(dir, 'ledger.json'), ledger);
  writeJsonAtomic(join(dir, 'candidates.json'), { at: now.toISOString(), capacity: { room: 20, freeHosts: freeHosts.length, queued: 3 } });
  writeJsonAtomic(join(root, 'loop-agents', 'fleet-lead', 'last-tick.json'), { at: now.getTime(), canary_pass_ratio: 0 });
  const launched: string[] = [];
  const ports = {
    ...template.d(now).ports,
    hosts: () => freeHosts,
    batchHost: (hostname: string) => ({ hostname, cpus: 8, load1: 0, freeRamMb: 32_768, totalRamMb: null }),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, _batchId: string, batchGoals: readonly { id: string }[]) => {
      launched.push(...batchGoals.map(g => `${host}:${g.id}`));
      return { ok: true, detail: 'started' };
    },
    readBatch: () => null,
    mail: () => true,
  } as unknown as ConductorPorts;
  return { dir, ports, basePolicy: { ...template.d(now).policy, yield: { ...template.d(now).policy.yield, capsuleShare: 0, subagentShare: 0 } }, launched }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-BD4828B3ACF1E576F60D-99',
    title: 'Fleet placement stays above target with running work and free hosts',
    async run(ctx) {
      const now = new Date('2026-12-22T07:00:00.000Z');
      const freeHosts = Array.from({ length: 10 }, (_, i) => `free-host-${i}`);
      const slotPolicy = liveStageSlotsPolicy();

      // E1: Reproduce the pre-fix failure mode where running work is omitted from the fleet-impl slot budget.
      const brokenRoot = join(ctx.universeRoot, 'broken');
      const broken = seedUniverse(brokenRoot, now, freeHosts);
      const rawSignals = queueSignals(brokenRoot, +now, slotPolicy, null);
      const strippedSignals = rawSignals.map(s => s.stage === 'fleet-impl' ? { ...s, running: undefined } : s);
      const brokenTick = stageSlotsTick({ now: +now, policy: slotPolicy, signalRows: strippedSignals, prev: null, hosts: [], ghShareLeft: null, fleetRoom: 20 });
      const brokenCap = (brokenTick.snapshot.stages['fleet-impl'] as { cap: number }).cap;
      assert.equal(brokenCap, 3, 'GOAL-FAIL-STRUCT-BD4828B3ACF1E576F60D-99-PROOF still checks the broken cap of 3');
      nodeExecution({ dir: broken.dir, now, policy: broken.basePolicy, runId: 'broken', ports: broken.ports });
      const brokenPlace = nodePlace({ dir: broken.dir, now, policy: broken.basePolicy, runId: 'broken', ports: { ...broken.ports, implementationCap: () => brokenCap } });
      assert.equal(brokenPlace.outcome, 'none');
      assert.equal(broken.launched.length, 0);
      const brokenCalls: string[][] = [];
      const brokenCatch = catchTick(brokenRoot, +now + 60_000, {
        git: () => ({ status: 1, stdout: '', stderr: '' }),
        hosts: () => freeHosts,
        decisions: [],
        snapshot: null,
        door: args => { brokenCalls.push([...args]); return { rc: 0, out: '' }; },
      }).result;
      ctx.recorder.event('reproduced-failure', { brokenCap, active: brokenCatch.active, numbers: brokenCatch.numbers });
      if (!brokenCatch.active.includes('Fleet placement below target:fleet-placement')) {
        return simWorldFailure('Expected Fleet placement below target on broken path', JSON.stringify(brokenCatch));
      }

      // C1: Fixed path accounts for running goals, cooldown, verification headroom, and missing-table fallback.
      const fixedRoot = join(ctx.universeRoot, 'fixed');
      const fixed = seedUniverse(fixedRoot, now, freeHosts);
      const fallback = liveFleetSlots({ now: +now, stateRoot: fixedRoot, inflight: new Map() });
      assert.match(fallback.why, /^host room \d+ · ceiling \d+$/);   // no table is read: the room is measured now

      const signals = queueSignals(fixedRoot, +now, slotPolicy, null);
      const fleetSignal = signals.find(s => s.stage === 'fleet-impl');
      assert.equal(fleetSignal?.waiting, 3);
      assert.equal(fleetSignal?.running, 5);

      const tick = stageSlotsTick({ now: +now, policy: slotPolicy, signalRows: signals, prev: null, hosts: [], ghShareLeft: null, fleetRoom: 20 });
      const stageCap = (tick.snapshot.stages['fleet-impl'] as { cap: number }).cap;
      assert.equal(stageCap, 8, 'GOAL-FAIL-STRUCT-BD4828B3ACF1E576F60D-99-PROOF still checks the fixed cap of 8');
      assert.ok(writeStageSlotsSnapshot(tick.snapshot, stageSlotsSnapshotPath(fixedRoot)));

      const measured = fleetSlotsFrom(JSON.parse(readFileSync(stageSlotsSnapshotPath(fixedRoot), 'utf8')), +now, slotPolicy.snapshotMaxAgeMin);
      assert.equal(measured?.cap, 8);
      const verification = liveStageVerification(fixedRoot, +now, [])('fleet-impl', stageCap, 20, 3);
      assert.equal(verification?.capRoom, 3);
      assert.equal(verification?.work?.running, 5);

      // The table on disk is now older and lower than the room: 6 with 5 running would leave one place for three waiting goals.
      const stale = JSON.parse(readFileSync(stageSlotsSnapshotPath(fixedRoot), 'utf8'));
      stale.stages['fleet-impl'].cap = 6;
      writeJsonAtomic(stageSlotsSnapshotPath(fixedRoot), stale);
      const facts = [{ ...missionFact('free-host-0', +now, false), paid: false, ncpu: 16, load1: 1, memAvailGb: 92, loadAt: now.toISOString() }];
      const caps: ReturnType<typeof liveFleetSlots>[] = [];
      nodeExecution({ dir: fixed.dir, now, policy: fixed.basePolicy, runId: 'fixed', ports: fixed.ports });
      const placed = nodePlace({ dir: fixed.dir, now, policy: fixed.basePolicy, runId: 'fixed', ports: { ...fixed.ports,
        implementationCap: (at, ledger) => { const cap = liveFleetSlots({ now: at, stateRoot: fixedRoot, inflight: fleetInflight(ledger), facts }); caps.push(cap); return cap; } } });
      assert.equal(caps[0]?.limit, 'host-room');
      assert.ok(caps[0]!.cap >= 8, JSON.stringify(caps[0]));
      assert.equal(placed.outcome, 'placed');
      assert.equal(fixed.launched.length, 3, 'GOAL-FAIL-STRUCT-BD4828B3ACF1E576F60D-99-PROOF still places the three waiting goals and no more');

      const fixedCalls: string[][] = [];
      const fixedCatch = catchTick(fixedRoot, +now + 60_000, {
        git: () => ({ status: 1, stdout: '', stderr: '' }),
        hosts: () => freeHosts,
        decisions: [],
        snapshot: null,
        door: args => { fixedCalls.push([...args]); return { rc: 0, out: '' }; },
      }).result;
      ctx.recorder.event('fixed-placement', { stageCap, launched: fixed.launched.length, active: fixedCatch.active, numbers: fixedCatch.numbers });
      const nums = fixedCatch.numbers as Record<string, number | null>;
      if (nums.placed_per_30m !== 3 || nums.done_1h !== 22 || nums.failed_1h !== 0 || nums.canary_pass_ratio !== 0) {
        return simWorldFailure('Unexpected catch numbers after placement', JSON.stringify(fixedCatch.numbers));
      }
      if (fixedCatch.active.some(a => a.startsWith('Fleet placement below target')) || fixedCalls.some(c => c[2] === 'Fleet placement below target')) {
        return simWorldFailure('Fleet placement below target still triggered after fix', JSON.stringify({ active: fixedCatch.active, fixedCalls }));
      }

      // Finding 1 regression: an adopted batch without endedAt is still running (matches fleetInflight).
      const adoptedRoot = join(ctx.universeRoot, 'adopted-running');
      seedUniverse(adoptedRoot, now, freeHosts);
      const adoptedLedgerPath = join(adoptedRoot, 'loop-agents', 'fleet-conductor', 'ledger.json');
      const adoptedLedger = JSON.parse(readFileSync(adoptedLedgerPath, 'utf8')) as Ledger;
      (adoptedLedger.batches['running-batch'] as unknown as Record<string, unknown>).adopted = { by: 'elan', at: new Date(+now - 10 * 60_000).toISOString() };
      writeJsonAtomic(adoptedLedgerPath, adoptedLedger);
      const adoptedSignals = queueSignals(adoptedRoot, +now, slotPolicy, null);
      const adoptedFleet = adoptedSignals.find(s => s.stage === 'fleet-impl');
      assert.equal(adoptedFleet?.running, 5, 'adopted batch without endedAt must count toward queueSignals.running');
      assert.equal(adoptedFleet?.waiting, 3);
      const adoptedTick = stageSlotsTick({ now: +now, policy: slotPolicy, signalRows: adoptedSignals, prev: null, hosts: [], ghShareLeft: null, fleetRoom: 20 });
      assert.equal((adoptedTick.snapshot.stages['fleet-impl'] as { cap: number }).cap, 8, 'adopted-in-flight goals must count in stage cap');
      const adoptedCap = liveFleetSlots({ now: +now, stateRoot: adoptedRoot, inflight: fleetInflight(adoptedLedger), facts });
      assert.ok(adoptedCap.cap >= 8, `adopted-in-flight goals must count in liveFleetSlots room: ${JSON.stringify(adoptedCap)}`);

      // fleet-impl names cooldown_min 20. Inside that window the cap holds; after it, demand resizes.
      assert.equal(slotPolicy.stages['fleet-impl']!.cooldownMin, 20, 'GOAL-FAIL-STRUCT-BD4828B3ACF1E576F60D-99-PROOF checks fleet-impl cooldown_min 20');
      const soon = +now + 5 * 60_000;
      const soonSignals = adoptedSignals.map(s => s.stage === 'fleet-impl' ? { ...s, at: new Date(soon).toISOString(), waiting: 4 } : s);
      const heldTick = stageSlotsTick({ now: soon, policy: slotPolicy, signalRows: soonSignals, prev: adoptedTick.snapshot, hosts: [], ghShareLeft: null, fleetRoom: 20 });
      assert.equal((heldTick.snapshot.stages['fleet-impl'] as { cap: number }).cap, 8, 'fleet-impl holds the cap inside cooldown_min 20');
      const later = +now + 20 * 60_000;
      const laterSignals = adoptedSignals.map(s => s.stage === 'fleet-impl' ? { ...s, at: new Date(later).toISOString(), waiting: 4 } : s);
      const nextTick = stageSlotsTick({ now: later, policy: slotPolicy, signalRows: laterSignals, prev: adoptedTick.snapshot, hosts: [], ghShareLeft: null, fleetRoom: 20 });
      assert.equal((nextTick.snapshot.stages['fleet-impl'] as { cap: number }).cap, 9, 'demand resizes once cooldown_min 20 has passed');

      return { ok: true };
    },
  },
];
