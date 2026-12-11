import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectedLandingChecks, replayLandingChecks } from './ta-land-land-tsc-timeout.js';
import { loadLandChecksPolicy, runRemoteCheck, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { baseLockWaitSeconds, withBaseCacheLock } from '../../../../scripts/land/tsc-radius.js';
import { deriveOwner } from '../../../kit/cos-capacity/index.js';

test('owner resolution preserves stage precedence and first matching incident', () => {
  const map = { actors: new Map([['TC', { slaMin: 1 }], ['UX', { slaMin: 1 }]]), events: [{ match: /^land/, owner: 'TC' }, { match: /land/, owner: 'UX' }], kpiTree: { stages: [{ stage: 'review', kpi: 'checked', owner: 'UX' }] } };
  const row = { id: 'event', at: 0, source: 'incident' as const, sender: 'test', kind: 'land-timeout', body: '' };
  expect(deriveOwner(map, row)).toBe('TC');
  expect(deriveOwner(map, { ...row, stage: 'checked' })).toBe('UX');
  expect(deriveOwner(map, { ...row, incident_key: 'other' })).toBeNull();
});

test('a held base-cache lock returns unmeasured within the remote waiting budget', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-lock-sim-'));
  const lock = join(root, 'base.lock');
  const remote = loadLandChecksPolicy();
  const radius = loadTscRadiusPolicy();
  writeFileSync(lock, String(process.pid));
  let now = 0;
  const clock = spyOn(Date, 'now').mockImplementation(() => now);
  const sleep = spyOn(Atomics, 'wait').mockImplementation(() => { now += remote.slots!.waitSec! * 1000; return 'timed-out'; });
  try {
    expect(withBaseCacheLock(lock, radius, remote, () => 'unexpected')).toEqual({ lockTimeout: true });
    expect(now).toBe(remote.slots!.waitSec! * 1000);
  } finally {
    sleep.mockRestore();
    clock.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('base cache lock cannot consume the entire remote check timeout', () => {
  const remote = loadLandChecksPolicy();
  const radius = loadTscRadiusPolicy();
  expect(baseLockWaitSeconds(radius, remote)).toBeLessThan(remote.timeoutSec.tsc);
  expect(baseLockWaitSeconds(radius, remote)).toBe(remote.slots!.waitSec!);
  expect(baseLockWaitSeconds({ ...radius, baseCache: { ...radius.baseCache, lockWaitSec: remote.slots!.waitSec! / 2 } }, remote)).toBe(remote.slots!.waitSec! / 2);
  expect(baseLockWaitSeconds(radius, { ...remote, slots: { ...remote.slots!, waitSec: radius.baseCache.lockWaitSec } })).toBe(remote.timeoutSec.tsc - remote.sshConnectTimeoutSec);
});

test('a terminated remote process cannot reuse a success line', () => {
  const io: RemoteIo = {
    createBundle: () => null, copy: () => false, removeLocal: () => {}, now: () => 0,
    ssh: () => ({ status: null, stdout: 'TSC_PREFLIGHT result=passed\n', stderr: 'terminated' }),
  };
  const result = runRemoteCheck('tsc', { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: '.', hosts: ['fixture-first'] }, io, loadLandChecksPolicy());
  expect(result.status).toBe('unmeasured');
  expect(result.line).toBe('TSC_PREFLIGHT result=unmeasured reason=process-terminated');
});

test('a timeout cannot expose a stale success line', () => {
  const io: RemoteIo = {
    createBundle: () => null, copy: () => false, removeLocal: () => {}, now: () => 0,
    ssh: () => ({ status: 124, stdout: 'TSC_PREFLIGHT result=passed\n', stderr: '' }),
  };
  const result = runRemoteCheck('tsc', { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: '.', hosts: ['fixture-first'] }, io, loadLandChecksPolicy());
  expect(result.rc).toBe(2);
  expect(result.line).toBe('TSC_PREFLIGHT result=unmeasured reason=timeout');
});

test('landing preflight waits for capacity, retries a timeout, and preserves a measured type error', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-tsc-sim-'));
  try {
    expect(replayLandingChecks(root)).toEqual(expectedLandingChecks);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
