// DISK-REPLACE-TRIES-AGAIN — Retry replacement of a disk-full machine when first start fails while disk growth persists
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { machineLifecycle, policy, type DiskGrowth, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { machineSwitchesOn } from '../ops/machine-switches.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DISK-REPLACE-TRIES-AGAIN',
    title: 'Retry replacement of a disk-full machine when first start fails while disk growth persists',
    async run(ctx) {
      const root = ctx.universeRoot;
      await machineSwitchesOn(root);
      const savedDrain = policy.drain_seconds;
      policy.drain_seconds = 1;
      try {
        // C1 / U1: First replacement start fails while growDisk is stalled (holding grow.lock).
        // Next reading arrives while disk growth still stands and grow.lock is still held -> must retry provision.
        let releaseGrow1!: (g: DiskGrowth) => void;
        const grow1Pending = new Promise<DiskGrowth>(resolve => { releaseGrow1 = resolve; });
        let provisionCalls1 = 0;
        let retired1 = false;
        let terminated1 = false;
        const host1 = {
          host: 'worker-c1',
          paid: true,
          preemptible: false,
          paidApproved: true,
          hq: false,
          roles: [],
          health: 'healthy',
          registryHealth: 'ready',
          diskFreeMb: 30 * 1024,
          priority: 1,
          ncpu: null,
          note: null,
          source: 'ledger',
        } as unknown as HostFact;
        const doors1: MachineDoors = {
          async provision() {
            provisionCalls1++;
            if (provisionCalls1 === 1) throw Error('Unverified worker: tailnetIp');
            return 'fresh-c1';
          },
          async join() {},
          async verify() { return true; },
          live() {},
          withdraw() {},
          busy: () => false,
          serving: () => true,
          retire() { retired1 = true; },
          async deleteDevice() {},
          async terminate() { terminated1 = true; },
          async reuse() {},
          escalate() {},
          growDisk: () => grow1Pending,
        };

        let tick1Failed = false;
        try {
          await machineLifecycle(root, host1, {
            measuredAt: '2026-12-25T00:01:00.000Z',
            diskPercent: 85,
            outcome: 'not-ready',
            failed: ['disk'],
          }, doors1);
        } catch (err) {
          if (String(err).includes('failed at provision')) tick1Failed = true;
          else throw err;
        }
        if (!tick1Failed) {
          return simWorldFailure('c1-first-start-did-not-fail', 'Expected first replacement start to fail at provision');
        }

        // Tick 2: grow.lock is STILL held by tick 1's stalled growDisk.
        // A new reading arrives with disk growth still standing (30 GB < 50 GB proactive threshold).
        await machineLifecycle(root, host1, {
          measuredAt: '2026-12-25T00:02:00.000Z',
          diskPercent: 80,
          outcome: 'ready',
        }, doors1);

        ctx.recorder.event('c1.retry', { provisionCalls: provisionCalls1, retired: retired1, terminated: terminated1 });
        if (provisionCalls1 !== 2 || !retired1 || !terminated1) {
          return simWorldFailure(
            'c1-retry-blocked-by-grow-lock',
            `Expected provisionCalls=2, retired=true, terminated=true, got provisionCalls=${provisionCalls1}, retired=${retired1}, terminated=${terminated1}`,
          );
        }

        // Release tick 1's growDisk so no background promise leaks.
        releaseGrow1({ outcome: 'grown', volumeGb: 200, targetGb: 300 });
        await new Promise(resolve => setTimeout(resolve, 20));

        // E1: A new report says ready, but diskPlan still considers capacity insufficient under its proactive threshold,
        // when a late capped answer arrives -> must NOT skip hold, and retry must still work on next reading.
        let releaseGrow2!: (g: DiskGrowth) => void;
        const grow2Pending = new Promise<DiskGrowth>(resolve => { releaseGrow2 = resolve; });
        let provisionCalls2 = 0;
        let holds2 = 0;
        let retired2 = false;
        const host2 = {
          ...host1,
          host: 'worker-e1',
          diskFreeMb: 30 * 1024,
        } as unknown as HostFact;
        const doors2: MachineDoors = {
          async provision() {
            provisionCalls2++;
            if (provisionCalls2 === 1) throw Error('Unverified worker: tailnetIp');
            return 'fresh-e1';
          },
          async join() {},
          async verify() { return true; },
          live() {},
          withdraw() {},
          busy: () => false,
          serving: () => true,
          retire() { retired2 = true; },
          async deleteDevice() {},
          async terminate() {},
          async reuse() {},
          escalate() {},
          growDisk: () => grow2Pending,
          async reclaim() { return 20; },
          hold() { holds2++; },
        };

        try {
          await machineLifecycle(root, host2, {
            measuredAt: '2026-12-25T00:03:00.000Z',
            diskPercent: 85,
            outcome: 'not-ready',
            failed: ['disk'],
          }, doors2);
        } catch (err) {
          if (!String(err).includes('failed at provision')) throw err;
        }

        // Write a newer report to host-readiness/last.json that says 'ready' (not failing disk readiness check),
        // while host2.diskFreeMb (30 GB) is still below the proactive threshold (50 GB).
        mkdirSync(join(root, 'host-readiness'), { recursive: true });
        writeFileSync(join(root, 'host-readiness/last.json'), JSON.stringify({
          results: [{
            host: 'worker-e1',
            measuredAt: '2026-12-25T00:04:00.000Z',
            outcome: 'ready',
            diskPercent: 80,
          }],
        }));

        // Late capped answer arrives from tick 1's growDisk.
        releaseGrow2({ outcome: 'capped', volumeGb: 300 });
        await new Promise(resolve => setTimeout(resolve, 30));

        const state2AfterCap = JSON.parse(readFileSync(join(root, 'machine-lifecycle/worker-e1.json'), 'utf8')) as { held?: boolean };
        ctx.recorder.event('e1.late-cap', { holds: holds2, held: state2AfterCap.held === true });
        if (holds2 !== 1 || state2AfterCap.held !== true) {
          return simWorldFailure(
            'e1-late-cap-skipped-hold-on-ready',
            `Expected holds=1 and held=true when ready report is still below proactive threshold, got holds=${holds2}, held=${state2AfterCap.held}`,
          );
        }

        // Next reading arrives (ready, still below proactive threshold) -> retry must still succeed.
        await machineLifecycle(root, host2, {
          measuredAt: '2026-12-25T00:04:00.000Z',
          diskPercent: 80,
          outcome: 'ready',
        }, doors2);

        ctx.recorder.event('e1.retry', { provisionCalls: provisionCalls2, retired: retired2 });
        if (provisionCalls2 !== 2 || !retired2) {
          return simWorldFailure(
            'e1-retry-failed-after-ready-cap',
            `Expected provisionCalls=2 and retired=true, got provisionCalls=${provisionCalls2}, retired=${retired2}`,
          );
        }

        ctx.recorder.event('simkit.metric', {
          tasks: 2,
          completed: 2,
          hints: 0,
          calls: provisionCalls1 + provisionCalls2,
        });
        return { ok: true };
      } finally {
        policy.drain_seconds = savedDrain;
      }
    },
  },
];
