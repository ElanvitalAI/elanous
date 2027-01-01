import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from './index.js';
import { loadJobKinds } from './live.js';

test('opposite host orders preserve the same distinct waiting reasons', () => {
  const reasons: (string | undefined)[] = [];
  for (const reverse of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), 'desk-host-order-'));
    try {
      const now = 1_700_000_000_000;
      const store = fileDeskStore(root, () => now);
      const kinds = loadJobKinds();
      for (let i = 0; i < 4; i++) {
        const running = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: `running-${i}`, version: 'sim', build: 'sim' } }, now).job;
        store.write({ ...running, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString() });
      }
      const job = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: 'waiting', version: 'sim', build: 'sim', avoid_hosts: 'host-b' } }, now).job;
      const hosts = [{ host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] }, { host: 'host-b', free: 4, slotCap: 4, tags: ['capability:userns'] }];
      const result = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => reverse ? [...hosts].reverse() : hosts, registryHosts: () => new Set(['host-a', 'host-b']), launch: () => 1, alive: () => true, kill: () => {} });
      reasons.push(result.waiting?.find(row => row.key === job.key)?.why);
      expect(result.launched).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  expect(reasons).toEqual(['host-a: room-0 (available 0, need 1), host-b: avoided, host-a busy (4 slots; 4/4 used), no seat available', 'host-a: room-0 (available 0, need 1), host-b: avoided, host-a busy (4 slots; 4/4 used), no seat available']);
});

test('a measured zero seat count is not unread, but an invalid count is', () => {
  for (const [free, reason] of [[0, 'room-0'], [Number.NaN, 'no room hosts, host-a seats unread']] as const) {
    const root = mkdtempSync(join(tmpdir(), 'desk-zero-unread-'));
    try {
      const now = 1_700_000_000_000;
      const store = fileDeskStore(root, () => now);
      const kinds = loadJobKinds();
      const job = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
      const result = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => [{ host: 'host-a', free, slotCap: 4, tags: ['capability:userns'] }], registryHosts: () => new Set(['host-a']), launch: () => 1, alive: () => true, kill: () => {} });
      expect(result.waiting?.find(row => row.key === job.key)?.why).toBe(free === 0 ? 'host-a: room-0 (available 0, need 1)' : reason);
      expect(result.launched).toEqual([]);
      expect(store.read(job.key)?.status).toBe('queued');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
