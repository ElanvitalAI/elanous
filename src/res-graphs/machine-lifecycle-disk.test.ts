// MACHINE-LIFECYCLE-DISK-DEGRADED-REPLACE (12-21): a readiness «disk» failure is a replacement cause even below disk_percent.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { diskNext, diskPlan, diskShort, machineLifecycle, machinePlan, policy } from './machine-lifecycle.js';
import { ladderScenes } from '../ux-sim/sim-world/ops/disk-ladder.js';
import { machineSwitchesOn } from '../ux-sim/sim-world/ops/machine-switches.js';
import { fixedInstance, rootGrowScript } from './machine-live.js';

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

test('grow ladder: +100 by the volume size up to 300 · spots never grow', () => {
  const root = mkdtempSync(join(tmpdir(), 'ml-disk-'));
  try {
    const ready = (n: number, pct: number) => ({ measuredAt: at(n), diskPercent: pct, outcome: 'ready' });
    expect(diskPlan(root, { diskFreeMb: 30 * 1024 }, ready(4, 80))).toEqual({ low: true, rootGb: 150 });
    expect(machinePlan(root, { ...fixed, diskFreeMb: 30 * 1024 } as HostFact, ready(5, 80))).toMatchObject({ reason: 'disk' });
    expect([150, 246, 250, 300, 400].map(gb => diskNext(root, gb))).toEqual([250, 300, 300, null, null]);
    // plenty of room · unmeasured 0 · a spot under the mark → no disk cause
    expect(diskPlan(root, { diskFreeMb: 62 * 1024 }, ready(7, 57)).low).toBe(false);
    expect(diskPlan(root, { diskFreeMb: 0 }, ready(8, 50)).low).toBe(false);
    expect(diskPlan(root, { diskFreeMb: 10 * 1024, preemptible: true }, ready(9, 80)).low).toBe(false);
    expect(opsNumber('machine-lifecycle.yaml#disk_replace_from_gb', root)).toBe(200);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a degraded fixed VM whose readiness passes again recovers', () => {
  const root = mkdtempSync(join(tmpdir(), 'ml-disk-'));
  try {
    const vm = { ...fixed, kind: 'vm', diskFreeMb: 62 * 1024 } as unknown as HostFact;
    expect(machinePlan(root, vm, { measuredAt: at(10), diskPercent: 57, outcome: 'ready', failed: [] })?.reason).toBe('recover');
    expect(machinePlan(root, { ...vm, preemptible: true } as HostFact, { measuredAt: at(11), diskPercent: 57, outcome: 'ready' })?.reason).toBe('keep');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [name, scene] of Object.entries(ladderScenes)) test('ladder scene · ' + name, scene);

test('guest script follows the mounted partition and refuses mismatched or unsupported roots', async () => {
  const { writeFileSync, readFileSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'root-grow-'));
  try {
    const mock = (name: string, body: string) => writeFileSync(join(dir, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
    mock('findmnt', 'case "$*" in *SOURCE*) echo /dev/nvme2n1p3 ;; *) echo "${FS:-ext4}" ;; esac');
    mock('readlink', 'echo "$2"');
    mock('id', 'echo 0');
    mock('lsblk', 'case "$*" in *TYPE*) echo part ;; *PARTN*) echo 3 ;; *PKNAME*) echo nvme2n1 ;; *SERIAL*) echo "${SERIAL:-volabc123}" ;; esac');
    for (const name of ['growpart', 'resize2fs', 'xfs_growfs']) mock(name, `echo '${name}' "$@" >> "$LOG"`);
    const log = join(dir, 'calls');
    const run = (env: Record<string, string> = {}) => spawnSync('sh', ['-c', rootGrowScript('vol-abc123', '/dev/sda1')], {
      env: { ...process.env, PATH: dir + ':' + process.env.PATH, LOG: log, ...env }, encoding: 'utf8',
    });
    expect(run().status).toBe(0);
    expect(readFileSync(log, 'utf8')).toBe('growpart /dev/nvme2n1 3\nresize2fs /dev/nvme2n1p3\n');
    writeFileSync(log, '');
    expect(run({ SERIAL: 'vol-other' }).status).not.toBe(0);
    expect(run({ FS: 'btrfs' }).status).not.toBe(0);
    expect(readFileSync(log, 'utf8')).toBe('');
    expect(run({ FS: 'xfs' }).status).toBe(0);
    expect(readFileSync(log, 'utf8')).toBe('growpart /dev/nvme2n1 3\nxfs_growfs /\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fixed inventory identity is unique, running, and unprotected', async () => {
  const h = { host: 'fixed-test', tags: ['cloud:aws'] } as unknown as HostFact;
  const vm = { provider: 'aws' as const, id: 'i-fixed', name: 'fixed-test', state: 'running', protected: null };
  const census = (hosts: typeof vm[]) => async () => ({ hosts, providers: [] });
  expect((await fixedInstance(h, census([vm]))).id).toBe('i-fixed');
  await expect(fixedInstance(h, census([vm, vm]))).rejects.toThrow('Unverified');
  await expect(fixedInstance(h, census([{ ...vm, state: 'stopped' }]))).rejects.toThrow('Unverified');
  await expect(fixedInstance(h, async () => ({ hosts: [{ ...vm, protected: true }], providers: [] }))).rejects.toThrow('Unverified');
});

for (const [name, diskPercent, expectedHolds] of [['measured', 50, 0], ['missing', undefined, 1], ['invalid', -1, 1]] as const) test('late capped answer requires clearance evidence: ' + name, async () => {
  const root = mkdtempSync(join(tmpdir(), 'ml-late-cap-'));
  const savedDrain = policy.drain_seconds;
  policy.drain_seconds = 1;
  try {
    await machineSwitchesOn(root);
    let release!: (g: { outcome: 'capped'; volumeGb: number }) => void;
    const pending = new Promise<{ outcome: 'capped'; volumeGb: number }>(r => { release = r; });
    let holds = 0;
    const h = { host: 'cap-recovered', paid: true, preemptible: false, paidApproved: true, hq: false, roles: [], health: 'healthy', registryHealth: 'ready', diskFreeMb: 80 * 1024 } as unknown as HostFact;
    await expect(machineLifecycle(root, h, { measuredAt: at(1), diskPercent: 96, outcome: 'not-ready', failed: ['disk'] }, {
      async provision() { throw Error('Unverified worker: tailnetIp'); },
      async join() {}, async verify() { return true; }, live() {}, withdraw() {}, busy: () => false,
      retire() {}, async deleteDevice() {}, async terminate() {}, async reuse() {}, escalate() {},
      growDisk: () => pending,
      async reclaim() { return 20; },
      hold() { holds++; },
    })).rejects.toThrow('failed at provision');
    mkdirSync(join(root, 'host-readiness'), { recursive: true });
    writeFileSync(join(root, 'host-readiness/last.json'), JSON.stringify({
      results: [{ host: 'cap-recovered', measuredAt: at(2), outcome: 'ready', diskPercent }],
    }));
    release({ outcome: 'capped', volumeGb: 300 });
    await new Promise(r => setTimeout(r, 30));
    expect(holds).toBe(expectedHolds);
    const saved = JSON.parse(readFileSync(join(root, 'machine-lifecycle/cap-recovered.json'), 'utf8')) as { held?: boolean };
    expect(saved.held === true).toBe(expectedHolds === 1);
  } finally {
    policy.drain_seconds = savedDrain;
    rmSync(root, { recursive: true, force: true });
  }
});
