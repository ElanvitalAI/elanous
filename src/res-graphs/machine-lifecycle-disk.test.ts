// MACHINE-LIFECYCLE-DISK-DEGRADED-REPLACE (12-21): a readiness «disk» failure is a replacement cause even below disk_percent.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { diskPlan, diskShort, machinePlan } from './machine-lifecycle.js';
import { growRootVolume } from './machine-live.js';

const fixed = { host: 'synthetic-fixed', roles: ['test', 'test-shard'], paid: true, paidApproved: true, registryHealth: 'degraded' } as unknown as HostFact;
const at = (n: number) => new Date(Date.UTC(2026, 11, 21, 2, n)).toISOString();

test('readiness disk failure at 85 % plans a replacement, not keep', () => {
  const root = mkdtempSync(join(tmpdir(), 'ml-disk-'));
  try {
    const event = { measuredAt: at(1), diskPercent: 85, outcome: 'not-ready', failed: ['disk'] };
    expect(diskShort(event)).toBe(true);
    expect(machinePlan(root, fixed, event)?.reason).toBe('disk');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('other readiness failures keep the repair count path', () => {
  const root = mkdtempSync(join(tmpdir(), 'ml-disk-'));
  try {
    const event = { measuredAt: at(2), diskPercent: 40, outcome: 'not-ready', failed: ['gh'] };
    expect(diskShort(event)).toBe(false);
    expect(machinePlan(root, fixed, event)?.reason).toBe('keep');
    expect(diskShort({ measuredAt: at(3), outcome: 'ready', failed: ['disk'] })).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the disk floor is a registered operating value (YAML default 20)', () => {
  const root = mkdtempSync(join(tmpdir(), 'ml-disk-'));
  try { expect(opsNumber('host-readiness.yaml#checks.disk.min_free_gb', root)).toBe(20); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('grow ladder: pre-emptive mark → +100 up to 300 · beside the replacement · spots never grow', () => {
  const root = mkdtempSync(join(tmpdir(), 'ml-disk-'));
  try {
    const ready = (n: number, pct: number) => ({ measuredAt: at(n), diskPercent: pct, outcome: 'ready' });
    // 150 GB root, 30 GB free (80 %) → below the 35 GB mark → replacement starts and the bridge grows to 250
    expect(diskPlan(root, { diskFreeMb: 30 * 1024 }, ready(4, 80))).toEqual({ low: true, rootGb: 150, grow: 250 });
    expect(machinePlan(root, { ...fixed, diskFreeMb: 30 * 1024 } as HostFact, ready(5, 80))).toMatchObject({ reason: 'disk', grow: 250 });
    // 250 GB root: +100 would pass the 300 cap → replacement only
    expect(diskPlan(root, { diskFreeMb: 25 * 1024 }, ready(6, 90)).grow).toBeNull();
    // plenty of room · unmeasured 0 · a spot under the mark → no disk cause
    expect(diskPlan(root, { diskFreeMb: 62 * 1024 }, ready(7, 57)).low).toBe(false);
    expect(diskPlan(root, { diskFreeMb: 0 }, ready(8, 50)).low).toBe(false);
    expect(diskPlan(root, { diskFreeMb: 10 * 1024, preemptible: true }, ready(9, 80)).low).toBe(false);
    expect(opsNumber('machine-lifecycle.yaml#disk_grow_step_gb', root)).toBe(100);
    expect(opsNumber('machine-lifecycle.yaml#disk_grow_max_gb', root)).toBe(300);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('provider door: modify-volume to the target, then growpart — already at the cap does not resize', async () => {
  const calls: string[] = [];
  // 출처: #49095 — 150 GB root grows by the 100 GB step to 250, under the 300 cap.
  let size = 150;
  const run = async (_bin: string, _service: string, step: string, ...args: string[]) => {
    calls.push(step + (step === 'modify-volume' ? ':' + args[args.indexOf('--size') + 1] : ''));
    if (step === 'describe-instances') return JSON.stringify({ Reservations: [{ Instances: [{ InstanceId: 'i-sim', RootDeviceName: '/dev/nvme0n1', BlockDeviceMappings: [{ DeviceName: '/dev/nvme0n1', Ebs: { VolumeId: 'vol-sim' } }] }] }] });
    if (step === 'describe-volumes') return JSON.stringify({ Volumes: [{ VolumeId: 'vol-sim', State: 'in-use', Size: size }] });
    // 출처: #49095 — modify-volume reports the same 250 GB target the door asked for.
    if (step === 'modify-volume') { size = 250; return JSON.stringify({ VolumeModification: { TargetSize: 250 } }); }
    if (step === 'send-command') return JSON.stringify({ Command: { CommandId: 'cmd-sim' } });
    throw Error('unexpected ' + step);
  };
  await growRootVolume(run, 'i-sim', 250, 'ap-southeast-2');
  expect(calls).toEqual(['describe-instances', 'describe-volumes', 'modify-volume:250', 'send-command']);
  calls.length = 0;
  await growRootVolume(run, 'i-sim', 250);
  expect(calls).toEqual(['describe-instances', 'describe-volumes', 'send-command']);
  await expect(growRootVolume(run, 'i-sim', 100)).rejects.toThrow('Volume already larger');
});

test('a degraded fixed VM whose readiness passes again recovers', () => {
  const root = mkdtempSync(join(tmpdir(), 'ml-disk-'));
  try {
    const vm = { ...fixed, kind: 'vm', diskFreeMb: 62 * 1024 } as unknown as HostFact;
    expect(machinePlan(root, vm, { measuredAt: at(10), diskPercent: 57, outcome: 'ready', failed: [] })?.reason).toBe('recover');
    expect(machinePlan(root, { ...vm, preemptible: true } as HostFact, { measuredAt: at(11), diskPercent: 57, outcome: 'ready' })?.reason).toBe('keep');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
