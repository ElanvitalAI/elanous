import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { activeLease, type CellWriterLease, type LeaseStore } from '../../../nexus/cell-writer-lease.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { fleetDoor, offerable, parseAssignPolicy } from '../../../worker/assign.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { batchSlots, loadFleetBatchPolicy, runFleetBatch, type BatchGoal } from '../../../worker/fleet-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T14:00:00.000Z');
const SILENCE_MIN = 45;
const BATCH_SIZE = 20;

function fileLeaseStore(path: string): LeaseStore {
  writeFileSync(path, '', 'utf8');
  return {
    read: () => {
      if (!existsSync(path)) return [];
      return readFileSync(path, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as CellWriterLease);
    },
    append: (row) => {
      appendFileSync(path, `${JSON.stringify(row)}\n`, 'utf8');
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMPL-SUPPLY-SCALE-OUT',
    title: 'Fleet batch supply scale-out: >=20 concurrent capsules, 1 runner per cell, 0 DSP duplicates, headroom & release',
    async run(ctx) {
      const repoRoot = join(import.meta.dir, '../../../..');
      const stageSlotsRaw = readFileSync(join(repoRoot, 'graphs/policies/stage-slots.yaml'), 'utf8');
      const workerFleetRaw = readFileSync(join(repoRoot, 'graphs/policies/worker-fleet.yaml'), 'utf8');
      const stageDoc = parseYaml(stageSlotsRaw) as { stages?: Record<string, { ceiling?: number; wired?: boolean }> };
      const { policy: assignPolicy, errors: assignErrors } = parseAssignPolicy(workerFleetRaw);
      if (!assignPolicy || assignErrors.length > 0) {
        return simWorldFailure(assignErrors.join('; '), 'worker-fleet.yaml assign policy invalid');
      }
      const agyBrain = assignPolicy.spawnBrains.find((b) => b.family === 'acp:agy');
      if (!agyBrain || !agyBrain.model.startsWith('agy:') || agyBrain.missionBackend !== 'agy') {
        return simWorldFailure(JSON.stringify(agyBrain), 'acp:agy spawn_brain missing or malformed');
      }

      const root = join(ctx.universeRoot, 'supply-scale');
      mkdirSync(root, { recursive: true });
      const leases = fileLeaseStore(join(root, 'cell-writer-leases.jsonl'));
      const door = fleetDoor({ policy: assignPolicy, store: leases, silenceMin: SILENCE_MIN, now: () => T0 });
      const batchPolicy = loadFleetBatchPolicy(join(repoRoot, 'graphs/policies/worker-fleet.yaml'));

      let seq = 0;
      const ticks = new Map<string, number>();
      const spawnedCells: string[] = [];
      let dspRefusedWhileHeld = 0;

      const driver: FleetDriver = {
        id: 'child-harness',
        async spawn(input) {
          const ref = `cap-${++seq}`;
          ticks.set(ref, 2);
          spawnedCells.push(input.goal ?? ref);
          return { ref, registryId: `capsule:${ref}`, adopt: false };
        },
        async collect(ref) {
          const left = (ticks.get(ref) ?? 1) - 1;
          ticks.set(ref, left);
          return left > 0 ? { tail: 'working' } : { tail: 'done', result: { ok: true, summary: 'PR opened' } };
        },
        async stop() {
          return 'stopped';
        },
        async cleanup(ref) {
          return { salvaged: [], removed: [`.worktrees/capsule/${ref}`], left: [] };
        },
      };

      const store = new WorkerRegistryStore(':memory:', () => new Date(T0));
      const fleet = createWorkerFleet({ store, drivers: [driver] });
      const goals: BatchGoal[] = Array.from({ length: BATCH_SIZE }, (_, i) => ({
        id: `g-${i + 1}`,
        goal: `implement cell ${i + 1}`,
        cellId: `CELL-${String(i + 1).padStart(2, '0')}`,
      }));

      let checkedActiveLeases = false;
      const watching: Pick<typeof fleet, 'spawn' | 'collect' | 'stop'> = {
        spawn: (req) => fleet.spawn(req),
        collect: async (id) => {
          if (!checkedActiveLeases) {
            checkedActiveLeases = true;
            const rows = leases.read();
            for (const g of goals) {
              const offer = offerable(
                { id: g.cellId!, version: 'fleet' },
                { rows, nowMs: T0, silenceMin: SILENCE_MIN, policy: assignPolicy, asker: 'DSP/hand-1' },
              );
              if (!offer.ok && offer.why === 'lease-held') dspRefusedWhileHeld++;
            }
          }
          return fleet.collect(id);
        },
        stop: (id, why) => fleet.stop(id, why),
      };

      const host = { hostname: 'scale-vm', totalRamMb: 128_000, freeRamMb: 120_000, cpus: 32, load1: 0 };
      const batchResult = await runFleetBatch({
        goals,
        kind: 'child-harness',
        params: { repo: '/sim/repo' },
        owner: 'cli',
        claimSeat: 'OP/fleet-batch@scale-vm#101',
        host,
        policy: batchPolicy,
        fleet: watching,
        cellDoor: door,
        sleep: async () => { await Promise.resolve(); },
        now: () => T0,
      });
      store.close();

      // E1: capsule ends with no PR / failure -> lease released -> cell returns to DSP ready set
      const noPrResult = await runFleetBatch({
        goals: [{ id: 'e1', goal: 'no-pr cell', cellId: 'CELL-E1' }],
        kind: 'child-harness',
        params: { repo: '/sim/repo' },
        owner: 'cli',
        claimSeat: 'OP/fleet-batch@scale-vm#102',
        host,
        policy: batchPolicy,
        cellDoor: door,
        fleet: {
          spawn: async () => ({ ok: true, workerId: 'capsule:e1', driver: 'child-harness', selection: null }),
          collect: async () => ({ refused: 'no-pr' }),
          stop: async () => ({ ok: true }),
        } as unknown as Parameters<typeof runFleetBatch>[0]['fleet'],
        sleep: async () => { await Promise.resolve(); },
        now: () => T0,
      });
      const e1LeaseAfter = activeLease(leases.read(), 'fleet', 'CELL-E1', T0, SILENCE_MIN);
      const e1DspOfferAfter = offerable(
        { id: 'CELL-E1', version: 'fleet' },
        { rows: leases.read(), nowMs: T0, silenceMin: SILENCE_MIN, policy: assignPolicy, asker: 'DSP/hand-1' },
      );

      // E2: host room drops (load above guardian headroom) -> batchSlots pins to 0 (cpu limited)
      const overloaded = batchSlots(
        { hostname: 'scale-vm', totalRamMb: 128_000, freeRamMb: 120_000, cpus: 16, load1: 14 },
        batchPolicy,
      );

      const observed = {
        implCeiling: stageDoc.stages?.impl?.ceiling ?? 0,
        fleetImplCeiling: stageDoc.stages?.['fleet-impl']?.ceiling ?? 0,
        batchSlotsOnHost: batchSlots(host, batchPolicy).slots,
        spawnedCount: spawnedCells.length,
        doneCount: batchResult.envelopes.filter((e) => e.state === 'done').length,
        dspRefusedWhileHeld,
        e1State: noPrResult.envelopes[0]?.state ?? null,
        e1Released: e1LeaseAfter === undefined && e1DspOfferAfter.ok,
        overloadedSlots: overloaded.slots,
        overloadedLimitedBy: overloaded.limitedBy,
      };
      const expected = {
        implCeiling: 40,
        fleetImplCeiling: 40,
        batchSlotsOnHost: 28,
        spawnedCount: 20,
        doneCount: 20,
        dspRefusedWhileHeld: 20,
        e1State: 'failed',
        e1Released: true,
        overloadedSlots: 0,
        overloadedLimitedBy: 'cpu',
      };

      ctx.recorder.event('supply-scale-out', observed);
      if (!isDeepStrictEqual(observed, expected)) {
        return simWorldFailure(JSON.stringify(observed), `Expected ${JSON.stringify(expected)}`);
      }
      return { ok: true };
    },
  },
];
