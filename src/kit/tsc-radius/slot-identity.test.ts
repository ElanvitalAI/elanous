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
