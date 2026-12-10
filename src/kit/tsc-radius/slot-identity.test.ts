import { expect, test } from 'bun:test';
import { liveEntries, type SlotEntry } from './index.js';
import { fileSlotPorts, loadTscRadiusPolicy, pidIdentity } from './live.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const policy = loadTscRadiusPolicy().slots;
const entry: SlotEntry = { id: 'x', pid: 123, kind: 'land-full', gb: 9, startedAt: 0, owner: 'x', processIdentity: 'boot:start' };
const expired = policy.leaseSec['land-full'] * 1000 + 1;

test('expired live holder is retained, proven reused PID reclaimed, uncertainty fails closed', () => {
  const live = (identity: string | undefined, e = entry) => liveEntries([e], expired, () => true, policy, () => identity);
  expect(live('boot:start')).toEqual([entry]);
  expect(live('boot:new')).toEqual([]);
  expect(live(undefined)).toEqual([entry]);
  const legacy = { ...entry, processIdentity: undefined };
  expect(live('boot:new', legacy)).toEqual([legacy]);
  expect(liveEntries([entry], expired, () => false, policy, () => 'boot:start')).toEqual([]);
  expect(liveEntries([entry], 1, () => true, policy, () => 'boot:new')).toEqual([entry]);
});

test('file ledger exposes actual process identity where proc is available', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-identity-'));
  try {
    const ports = fileSlotPorts({ ...policy, dir });
    expect(ports.identity?.(process.pid)).toBe(pidIdentity(process.pid));
    if (process.platform === 'linux') expect(pidIdentity(process.pid)).toMatch(/^[^:]+:\d+$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// TSC-SLOT-LEAK-RECLAIM (12-09 22:5x KST): minim5 held 41 of 48 GB for protected entries whose launchers died before its boot —
// every train tsc shard waited wait_sec then «no-free-slot». Inside the lease a protected dead owner still holds (descendants);
// past it the plain rule applies: dead = reclaimed · alive with a proven different identity = reclaimed · unknown = retained.
test('protected entry: held inside the lease, reclaimed past it when the owner is dead or proven reused', () => {
  const kept: SlotEntry = { ...entry, retainOnOwnerDeath: true };
  expect(liveEntries([kept], 1, () => false, policy, () => undefined)).toEqual([kept]);
  expect(liveEntries([kept], expired, () => false, policy, () => undefined)).toEqual([]);
  expect(liveEntries([kept], expired, () => false, policy)).toEqual([]);
  expect(liveEntries([kept], expired, () => true, policy, () => 'boot:new')).toEqual([]);
  expect(liveEntries([kept], expired, () => true, policy, () => 'boot:start')).toEqual([kept]);
  expect(liveEntries([kept], expired, () => true, policy, () => undefined)).toEqual([kept]);
  expect(liveEntries([kept], expired, () => true, policy)).toEqual([kept]);
});

test('process identity is stable for a live pid on this platform', () => {
  const a = pidIdentity(process.pid);
  expect(a).toBeDefined();
  expect(pidIdentity(process.pid)).toBe(a);
});
