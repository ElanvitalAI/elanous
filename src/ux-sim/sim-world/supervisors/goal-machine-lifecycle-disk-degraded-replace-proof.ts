// GOAL-MACHINE-LIFECYCLE-DISK-DEGRADED-REPLACE-PROOF — Fixed VM disk shortage triggers bridge grow and golden replacement; readiness pass recovers degraded fixed VM
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { diskPlan, machineLifecycle, type DiskGrowth, type MachineDoors, type MachineEvent } from '../../../res-graphs/machine-lifecycle.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { machineSwitchesOn } from '../ops/machine-switches.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface TickCaseResult {
  outcome: string;
  plan: readonly { host: string; reason: string; failures: number; action: string }[];
  grows: number;
  growTargets: (number | null)[];
  provisions: number;
  lives: number;
  retired: number;
  holds: number;
}

function makeHost(host: string, overrides: Partial<HostFact> = {}): HostFact {
  return {
    host,
    paid: true,
    paidApproved: true,
    preemptible: false,
    hq: false,
    roles: ['test'],
    health: 'healthy',
    registryHealth: 'ready',
    priority: 1,
    ncpu: null,
    note: null,
    source: 'ledger',
    diskFreeMb: 60 * 1024,
    ...overrides,
  } as unknown as HostFact;
}

async function runTriggerCase(
  root: string,
  host: HostFact,
  event: MachineEvent,
  growOutcome: (next: (gb: number) => number | null) => DiskGrowth,
): Promise<TickCaseResult> {
  const now = new Date(event.measuredAt);
  const w = spotWorld(root, { now, placedBatches: () => ({}), stageSlots: () => ({ stages: {} }) });
  let grows = 0;
  const growTargets: (number | null)[] = [];
  let provisions = 0;
  let lives = 0;
  let retired = 0;
  let holds = 0;
  const doors: MachineDoors = {
    async growDisk(next) {
      grows++;
      return growOutcome(gb => {
        const target = next(gb);
        growTargets.push(target);
        return target;
      });
    },
    async provision() {
      provisions++;
      return `${host.host}-fresh`;
    },
    async join() {},
    async verify() { return true; },
    live() { lives++; },
    withdraw() {},
    busy: () => false,
    retire() { retired++; },
    async deleteDevice() {},
    async terminate() {},
    async reuse() {},
    escalate() {},
    hold() { holds++; },
  };
  try {
    mkdirSync(join(root, 'host-readiness'), { recursive: true });
    writeFileSync(
      join(root, 'host-readiness/last.json'),
      JSON.stringify({ results: [{ host: host.host, ...event }] }),
    );
    await machineSwitchesOn(root, now);
    const result = await machineTrigger(
      { input: { stage: 'live', vars: { stateRoot: root } } },
      false,
      w.deps(),
      () => [host],
      (r, h, ev) => machineLifecycle(r, h, ev, doors),
    );
    return {
      outcome: result.outcome,
      plan: result.plan,
      grows,
      growTargets,
      provisions,
      lives,
      retired,
      holds,
    };
  } finally {
    w.restoreEnv();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MACHINE-LIFECYCLE-DISK-DEGRADED-REPLACE-PROOF',
    title: 'Fixed VM disk shortage triggers bridge grow and golden replacement; readiness pass recovers degraded fixed VM',
    async run(ctx) {
      const failures: string[] = [];
      const at = (min: number) => new Date(Date.UTC(2026, 11, 22, 1, min)).toISOString();

      // 1. C1: Pinned VM with readiness disk failure (even below 95%) -> same-tick bridge grow (+100, cap 300) + golden replacement
      const diskFail = await runTriggerCase(
        join(ctx.universeRoot, 'pinned-disk-fail'),
        makeHost('pinned-disk-fail', { registryHealth: 'degraded', diskFreeMb: 35 * 1024 }),
        { measuredAt: at(1), outcome: 'not-ready', failed: ['disk'], diskPercent: 85 },
        next => ({ outcome: 'grown', volumeGb: 200, targetGb: next(200) ?? undefined }),
      );
      if (
        diskFail.outcome !== 'ok' ||
        diskFail.plan[0]?.reason !== 'disk' ||
        diskFail.grows !== 1 ||
        diskFail.growTargets[0] !== 300 ||
        diskFail.provisions !== 1 ||
        diskFail.retired !== 1
      ) {
        failures.push(`C1(disk-fail): expected ok, reason=disk, grows=1, target=300, provisions=1, retired=1; got ${JSON.stringify(diskFail)}`);
      }

      // 2. C1: Pinned VM with proactive low-disk (< 40 GB) while readiness=ready -> same-tick bridge grow (+100, cap 300) + golden replacement
      const proactiveLow = await runTriggerCase(
        join(ctx.universeRoot, 'pinned-proactive-low'),
        makeHost('pinned-proactive-low', { diskFreeMb: 30 * 1024 }),
        { measuredAt: at(2), outcome: 'ready', diskPercent: 80 },
        next => ({ outcome: 'grown', volumeGb: 200, targetGb: next(200) ?? undefined }),
      );
      if (
        proactiveLow.outcome !== 'ok' ||
        proactiveLow.plan[0]?.reason !== 'disk' ||
        proactiveLow.grows !== 1 ||
        proactiveLow.growTargets[0] !== 300 ||
        proactiveLow.provisions !== 1 ||
        proactiveLow.retired !== 1
      ) {
        failures.push(`C1(proactive-low): expected ok, reason=disk, grows=1, target=300, provisions=1, retired=1; got ${JSON.stringify(proactiveLow)}`);
      }

      // 3. C1: Degraded pinned VM whose readiness passes again -> recover without replacement
      const recover = await runTriggerCase(
        join(ctx.universeRoot, 'pinned-recover'),
        makeHost('pinned-recover', { registryHealth: 'degraded', diskFreeMb: 60 * 1024 }),
        { measuredAt: at(3), outcome: 'ready', diskPercent: 50, failed: [], passed: [] },
        () => ({ outcome: 'no-door', volumeGb: null }),
      );
      if (
        recover.outcome !== 'ok' ||
        recover.plan[0]?.reason !== 'recover' ||
        recover.grows !== 0 ||
        recover.provisions !== 0 ||
        recover.lives !== 1
      ) {
        failures.push(`C1(recover): expected ok, reason=recover, grows=0, provisions=0, lives=1; got ${JSON.stringify(recover)}`);
      }

      // 4. E1: Capped root (300 GB) -> replacement only, no expansion
      const capped = await runTriggerCase(
        join(ctx.universeRoot, 'pinned-capped'),
        makeHost('pinned-capped', { diskFreeMb: 25 * 1024 }),
        { measuredAt: at(4), outcome: 'not-ready', failed: ['disk'], diskPercent: 92 },
        next => {
          next(300);
          return { outcome: 'capped', volumeGb: 300 };
        },
      );
      if (
        capped.outcome !== 'ok' ||
        capped.plan[0]?.reason !== 'disk' ||
        capped.growTargets[0] !== null ||
        capped.provisions !== 1 ||
        capped.retired !== 1
      ) {
        failures.push(`E1(capped): expected ok, reason=disk, target=null, provisions=1, retired=1; got ${JSON.stringify(capped)}`);
      }

      // 5. E1: Spot VM -> no expansion
      const spot = await runTriggerCase(
        join(ctx.universeRoot, 'spot-low-disk'),
        makeHost('spot-low-disk', { preemptible: true, diskFreeMb: 30 * 1024 }),
        { measuredAt: at(5), outcome: 'not-ready', failed: ['disk'], diskPercent: 85 },
        next => ({ outcome: 'grown', volumeGb: 200, targetGb: next(200) ?? undefined }),
      );
      if (
        spot.outcome !== 'ok' ||
        spot.plan[0]?.reason !== 'disk' ||
        spot.grows !== 0
      ) {
        failures.push(`E1(spot): expected ok, reason=disk, grows=0; got ${JSON.stringify(spot)}`);
      }

      // 6. E1: Zero disk (diskFreeMb=0) -> treated as unmeasured with pinned fallback (no disk shortage, no expansion)
      const zeroDisk = await runTriggerCase(
        join(ctx.universeRoot, 'pinned-zero-disk'),
        makeHost('pinned-zero-disk', { diskFreeMb: 0 }),
        { measuredAt: at(6), outcome: 'ready' },
        next => ({ outcome: 'grown', volumeGb: 200, targetGb: next(200) ?? undefined }),
      );
      const zeroPlan = diskPlan(
        join(ctx.universeRoot, 'pinned-zero-disk'),
        { diskFreeMb: 0, preemptible: false },
        { measuredAt: at(6), outcome: 'ready', diskPercent: 50 },
      );
      if (
        zeroDisk.outcome !== 'ok' ||
        zeroDisk.plan[0]?.reason !== 'keep' ||
        zeroDisk.grows !== 0 ||
        zeroDisk.provisions !== 0 ||
        zeroPlan.low !== false ||
        zeroPlan.rootGb !== null
      ) {
        failures.push(`E1(zero-disk): expected ok, reason=keep, grows=0, provisions=0, low=false, rootGb=null; got ${JSON.stringify({ zeroDisk, zeroPlan })}`);
      }

      ctx.recorder.event('machine-lifecycle.disk-degraded-replace', {
        diskFailTarget: diskFail.growTargets[0],
        proactiveLowTarget: proactiveLow.growTargets[0],
        recoverReason: recover.plan[0]?.reason,
        cappedTarget: capped.growTargets[0],
        spotGrows: spot.grows,
        zeroDiskReason: zeroDisk.plan[0]?.reason,
      });

      if (failures.length > 0) {
        return simWorldFailure(failures.join(' | '), failures[0]!);
      }
      return {
        ok: true,
        summary: 'Pinned-VM disk failure and proactive low-disk expand (+100, cap 300) and replace; degraded pinned VM recovers; capped replaces only; spot never expands; zero disk is unmeasured',
      };
    },
  },
];
