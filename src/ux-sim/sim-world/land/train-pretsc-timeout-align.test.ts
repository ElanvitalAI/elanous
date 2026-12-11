import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { loadLandChecksPolicy, runRemoteCheck, type RemoteIo } from '../../../land-graph/land-checks-remote.js';

test('slot waiting consumes the remote check deadline', () => {
  const policy = loadLandChecksPolicy();
  let now = 0;
  let probes = 0;
  let executionBudget = 0;
  const slots = policy.slots!;
  const kbPerGb = 1024 * 1024;
  const total = (slots.memReserveGb + slots.memGb.tsc * 2) * kbPerGb;
  const io: RemoteIo = {
    createBundle: () => null,
    copy: () => false,
    removeLocal: () => {},
    now: () => now,
    sleep: ms => { now += ms; },
    probe: () => ({ status: 0, stdout: `${total}\n${++probes === 1 ? 0 : total}\n0\n0` }),
    ssh: (_host, _args, _script, timeoutMs) => {
      executionBudget = timeoutMs;
      return { status: 0, stdout: 'TSC_PREFLIGHT result=passed', stderr: '' };
    },
  };
  runRemoteCheck('tsc', { pr: '1', head: 'a', main: 'b', tree: '.', hosts: ['sim-host'] }, io, policy);
  expect(now).toBeGreaterThan(0);
  expect(executionBudget).toBeLessThanOrEqual(policy.timeoutSec.tsc * 1000 - now);
});

test('an exhausted tsc budget does not start an ssh check', () => {
  const policy = loadLandChecksPolicy();
  let now = 0;
  let sshCalls = 0;
  const io: RemoteIo = {
    createBundle: () => 'bundle',
    copy: () => { now = policy.timeoutSec.tsc * 1000; return true; },
    ssh: () => { sshCalls++; return { status: 0, stdout: 'TSC_PREFLIGHT result=passed', stderr: '' }; },
    removeLocal: () => {}, now: () => now,
  };
  const result = runRemoteCheck('tsc', { pr: '1', head: 'a', main: 'b', tree: '.', hosts: ['sim-host'] }, io, policy);
  expect(sshCalls).toBe(0);
  expect(result.status).toBe('unmeasured');
  expect(result.tried).toEqual([{ host: 'sim-host', status: 'unmeasured', why: 'timeout' }]);
});

test('copy is capped by the remaining tsc budget and timeout prevents ssh', () => {
  const policy = loadLandChecksPolicy();
  const budget = policy.timeoutSec.tsc * 1000;
  const remaining = policy.sshConnectTimeoutSec * 1000;
  let now = 0;
  let copyBudget = 0;
  let sshCalls = 0;
  const io: RemoteIo = {
    createBundle: () => { now = budget - remaining; return 'bundle'; },
    copy: (_host, _local, _remote, timeout) => { copyBudget = timeout; now += timeout; return false; },
    ssh: () => { sshCalls++; return { status: 0, stdout: '', stderr: '' }; },
    removeLocal: () => {}, now: () => now,
  };
  const result = runRemoteCheck('tsc', { pr: '1', head: 'a', main: 'b', tree: '.', hosts: ['sim-host'] }, io, policy);
  expect(copyBudget).toBe(remaining);
  expect(now).toBe(budget);
  expect(sshCalls).toBe(0);
  expect(result.tried).toEqual([{ host: 'sim-host', status: 'unmeasured', why: 'timeout' }]);
});

test('budget exhausted before copy skips both copy and ssh', () => {
  const policy = loadLandChecksPolicy();
  let now = 0;
  let copyCalls = 0;
  let sshCalls = 0;
  const io: RemoteIo = {
    createBundle: () => { now = policy.timeoutSec.tsc * 1000; return 'bundle'; },
    copy: () => { copyCalls++; return true; },
    ssh: () => { sshCalls++; return { status: 0, stdout: '', stderr: '' }; },
    removeLocal: () => {}, now: () => now,
  };
  const result = runRemoteCheck('tsc', { pr: '1', head: 'a', main: 'b', tree: '.', hosts: ['sim-host'] }, io, policy);
  expect(copyCalls).toBe(0);
  expect(sshCalls).toBe(0);
  expect(result.tried).toEqual([{ host: 'sim-host', status: 'unmeasured', why: 'timeout' }]);
});

test('copy timeout skips ssh even when overall budget remains', () => {
  const policy = loadLandChecksPolicy();
  let now = 0;
  let sshCalls = 0;
  const io: RemoteIo = {
    createBundle: () => 'bundle',
    copy: (_host, _local, _remote, timeout) => { now += timeout; return 'timeout'; },
    ssh: () => { sshCalls++; return { status: 0, stdout: '', stderr: '' }; },
    removeLocal: () => {}, now: () => now,
  };
  const result = runRemoteCheck('tsc', { pr: '1', head: 'a', main: 'b', tree: '.', hosts: ['sim-host'] }, io, policy);
  expect(now).toBe(policy.copyTimeoutSec * 1000);
  expect(now).toBeLessThan(policy.timeoutSec.tsc * 1000);
  expect(sshCalls).toBe(0);
  expect(result.tried).toEqual([{ host: 'sim-host', status: 'unmeasured', why: 'timeout' }]);
});

test('successful copy time is deducted from the ssh budget', () => {
  const policy = loadLandChecksPolicy();
  let now = 0;
  let sshBudget = 0;
  const io: RemoteIo = {
    createBundle: () => 'bundle',
    copy: () => { now += policy.sshConnectTimeoutSec * 1000; return true; },
    ssh: (_host, _args, _script, timeout) => { sshBudget = timeout; return { status: 0, stdout: 'TSC_PREFLIGHT result=passed', stderr: '' }; },
    removeLocal: () => {}, now: () => now,
  };
  const result = runRemoteCheck('tsc', { pr: '1', head: 'a', main: 'b', tree: '.', hosts: ['sim-host'] }, io, policy);
  expect(sshBudget).toBe(policy.timeoutSec.tsc * 1000 - now);
  expect(result.status).toBe('passed');
});

test('no-host refusal retains its existing result', () => {
  const io: RemoteIo = {
    createBundle: () => { throw new Error('unexpected bundle'); }, copy: () => false,
    ssh: () => { throw new Error('unexpected ssh'); }, removeLocal: () => {}, now: () => 0,
  };
  expect(runRemoteCheck('tsc', { pr: '1', head: 'a', main: 'b', tree: '.', hosts: [] }, io, loadLandChecksPolicy())).toEqual({
    kind: 'tsc', host: '', status: 'unmeasured', rc: 2,
    line: 'TSC_PREFLIGHT result=unmeasured reason=no-hosts', errors: [], secs: 0, tried: [],
  });
});

test('scene runs in the isolated CLI universe for three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pretsc-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await simCli(['--test', '--config-dir', root, 'sim', 'world', 'run', 'land', '--seed', String(seed), '--engine', 'graph', '--only', 'TRAIN-PRETSC-TIMEOUT-ALIGN'], {
        mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']],
      });
      expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: '' });
      expect(result.stdout).toContain('TRAIN-PRETSC-TIMEOUT-ALIGN');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, loadLandChecksPolicy().copyTimeoutSec * 1000);
