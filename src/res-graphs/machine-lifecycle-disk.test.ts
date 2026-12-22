// MACHINE-LIFECYCLE-DISK-DEGRADED-REPLACE (12-21): a readiness «disk» failure is a replacement cause even below disk_percent.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import type { HostFact } from '../kit/resource-facts/types.js';
import { diskNext, diskPlan, diskShort, machinePlan } from './machine-lifecycle.js';
import { ladderScenes } from '../ux-sim/sim-world/ops/disk-ladder.js';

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
