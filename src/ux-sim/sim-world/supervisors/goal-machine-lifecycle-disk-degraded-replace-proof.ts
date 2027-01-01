// GOAL-MACHINE-LIFECYCLE-DISK-DEGRADED-REPLACE-PROOF — Fixed VM disk shortage triggers bridge grow and golden replacement; readiness pass recovers degraded fixed VM
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { diskPlan, machineLifecycle, type DiskGrowth, type MachineDoors, type MachineEvent } from '../../../res-graphs/machine-lifecycle.js';
import { growRootVolume } from '../../../res-graphs/machine-live.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { wholeThenBrokenOffThenWhole } from '../clean-second-run.js';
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
  growOutcome: (next: (gb: number) => number | null) => DiskGrowth | Promise<DiskGrowth>,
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
    run: context => wholeThenBrokenOffThenWhole(context, 'machine-lifecycle.disk-short', async ctx => {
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

      ctx.recorder.event('machine-lifecycle.disk-short', { grows: diskFail.grows, provisions: diskFail.provisions });

      // The failed disk check alone is enough: the last count of free space is still above the line.
      const checkOnly = await runTriggerCase(
        join(ctx.universeRoot, 'pinned-check-only'),
        makeHost('pinned-check-only', { diskFreeMb: 60 * 1024 }),
        { measuredAt: at(7), outcome: 'not-ready', failed: ['disk'], diskPercent: 60 },
        next => ({ outcome: 'grown', volumeGb: 200, targetGb: next(200) ?? undefined }),
      );
      if (checkOnly.plan[0]?.reason !== 'disk' || checkOnly.grows !== 1 || checkOnly.provisions !== 1 || checkOnly.retired !== 1) {
        failures.push(`C1(check-only): a failed disk check with room left must grow and replace; got ${JSON.stringify(checkOnly)}`);
      }

      // A growth that fails does not stop the replacement.
      const growFails = await runTriggerCase(
        join(ctx.universeRoot, 'pinned-grow-fails'),
        makeHost('pinned-grow-fails', { diskFreeMb: 25 * 1024 }),
        { measuredAt: at(8), outcome: 'not-ready', failed: ['disk'], diskPercent: 90 },
        next => ({ outcome: 'error', volumeGb: 200, targetGb: next(200) ?? undefined, error: 'the provider refused' }),
      );
      if (growFails.grows !== 1 || growFails.provisions !== 1 || growFails.retired !== 1) {
        failures.push(`C1(grow-fails): the new server must be prepared although the disk did not grow; got ${JSON.stringify(growFails)}`);
      }

      // The shipped grow door, with only the provider and the guest synthetic: it grows the root volume, not the first one of the list, waits
      // until the provider has left «modifying», and says «grown» only after the guest has the space.
      const ROOT_VOLUME = 'vol-0f00d';
      const steps: string[] = [];
      let volume = 200, guest = 200, changing = 0, waits = 0;
      const provider = async (_bin: string, _service: string, step: string, ...args: string[]): Promise<string> => {
        const id = args[args.indexOf('--volume-ids') + 1] ?? '';
        if (step === 'describe-instances') return JSON.stringify({ Reservations: [{ Instances: [{ InstanceId: 'i-sim', RootDeviceName: '/dev/xvda', BlockDeviceMappings: [
          { DeviceName: '/dev/sdb', Ebs: { VolumeId: 'vol-0da7a' } }, { DeviceName: '/dev/xvda', Ebs: { VolumeId: ROOT_VOLUME } }] }] }] });
        if (step === 'describe-volumes') return JSON.stringify({ Volumes: [{ VolumeId: id, State: 'in-use', Size: volume }] });
        if (step === 'describe-volumes-modifications') return JSON.stringify({ VolumesModifications: changing > 0 ? [{ ModificationState: changing-- > 1 ? 'modifying' : 'optimizing' }] : [] });
        if (step === 'modify-volume') { steps.push(`resize ${args[args.indexOf('--volume-id') + 1]} to ${args[args.indexOf('--size') + 1]}`); volume = 300; changing = 3; return '{}'; }
        throw new Error('no agent on this server');
      };
      const ssh = async (script: string) => {
        steps.push(script.includes(ROOT_VOLUME.replace('-', '')) ? 'guest root' : 'guest other');
        const before = guest;
        if (changing <= 1) guest = volume;
        return { status: 0, stdout: `guest_kb=${before}:${guest}`, stderr: '' };
      };
      const door = await growRootVolume(provider, 'i-sim', gb => gb + 100, { ssh, wait: async () => { waits++; } });
      if (door.outcome !== 'grown' || door.targetGb !== 300 || steps.join() !== `guest root,resize ${ROOT_VOLUME} to 300,guest root`) {
        failures.push(`C1(grow-door): the root volume must grow and then the guest; got ${JSON.stringify({ door, steps })}`);
      }
      if (waits !== 2) failures.push(`C1(grow-door): the door must wait while the provider is still changing the volume; waited ${waits} times`);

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
    }),
  },
];
