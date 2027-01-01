import { describe, expect, test } from 'bun:test';
import { loadLandChecksPolicy, parseCheckOutput, parseLandChecksPolicy, runRemoteCheck, type RemoteIo } from './land-checks-remote';

const policy = { sshConnectTimeoutSec: 10, copyTimeoutSec: 60, timeoutSec: { tsc: 900, isolation: 900 } };
const input = { pr: '123', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', main: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', tree: '/repo', hosts: ['host1', 'host2'] };
function fake(responses: { status: number | null; stdout: string; stderr: string }[], copied = true) {
  const calls: { method: string; args: unknown[] }[] = [];
  const io: RemoteIo = {
    createBundle: (...args) => { calls.push({ method: 'bundle', args }); return '/tmp/example.bundle'; },
    copy: (...args) => { calls.push({ method: 'copy', args }); return copied; },
    ssh: (...args) => { calls.push({ method: 'ssh', args }); return responses.shift() ?? { status: 255, stdout: '', stderr: '' }; },
    removeLocal: (...args) => { calls.push({ method: 'remove', args }); },
    now: () => 1000,
  };
  return { io, calls };
}

describe('remote land checks', () => {
  test('tries the next host after SSH failure', () => {
    const { io, calls } = fake([{ status: 255, stdout: '', stderr: 'offline' }, { status: 0, stdout: 'TSC_PREFLIGHT result=passed main=abc\n', stderr: '' }]);
    const result = runRemoteCheck('tsc', input, io, policy);
    expect(result.host).toBe('host2'); expect(result.status).toBe('passed');
    expect(result.tried).toEqual([{ host: 'host1', status: 'unmeasured', why: 'ssh-255' }, { host: 'host2', status: 'passed' }]);
    expect(calls.filter(c => c.method === 'bundle')).toHaveLength(1);
    expect(calls.filter(c => c.method === 'ssh')).toHaveLength(2);
  });
  test('isolation failure stops with both errors', () => {
    const { io, calls } = fake([{ status: 1, stdout: 'ISO_ERR first\nISO_ERR second\nISOLATION_PREFLIGHT result=failed\n', stderr: '' }]);
    const result = runRemoteCheck('isolation', input, io, policy);
    expect(result.status).toBe('failed'); expect(result.rc).toBe(1);
    expect(result.errors).toEqual(['ISO_ERR first', 'ISO_ERR second']);
    expect(calls.filter(c => c.method === 'ssh')).toHaveLength(1);
  });
  test('isolation conflict', () => {
    const { io } = fake([{ status: 3, stdout: 'ISOLATION_PREFLIGHT result=conflict\n', stderr: '' }]);
    const result = runRemoteCheck('isolation', input, io, policy);
    expect(result.status).toBe('conflict'); expect(result.rc).toBe(3);
  });
  test('missing or invalid result is unmeasured, and last preflight wins', () => {
    expect(parseCheckOutput('tsc', 'nothing')).toEqual({ status: 'unmeasured', line: '', errors: [] });
    expect(parseCheckOutput('tsc', 'TSC_PREFLIGHT result=passed\nTSC_PREFLIGHT result=unknown\n')).toEqual({ status: 'unmeasured', line: 'TSC_PREFLIGHT result=unknown', errors: [] });
  });
  test('all failed hosts clean the local bundle once', () => {
    const { io, calls } = fake([]);
    expect(runRemoteCheck('tsc', input, io, policy).status).toBe('unmeasured');
    expect(calls.filter(c => c.method === 'remove')).toEqual([{ method: 'remove', args: ['/tmp/example.bundle'] }]);
  });
  test('copy failure falls back to remote fetch; timeout retries even with output', () => {
    const { io, calls } = fake([{ status: 124, stdout: 'TSC_PREFLIGHT result=passed\n', stderr: '' }, { status: 0, stdout: 'TSC_PREFLIGHT result=passed\n', stderr: '' }], false);
    const result = runRemoteCheck('tsc', input, io, policy);
    expect(result.tried).toEqual([{ host: 'host1', status: 'unmeasured', why: 'timeout' }, { host: 'host2', status: 'passed' }]);
    expect((calls.filter(c => c.method === 'ssh')[0].args[1] as string[])[3]).toBe('-');
  });
  test('policy requires timeout_sec and loads the repository policy', () => {
    expect(() => parseLandChecksPolicy('schema: 1\nssh_connect_timeout_sec: 10\ncopy_timeout_sec: 60\n')).toThrow('timeout_sec');
    expect(loadLandChecksPolicy()).toEqual({ sourceDirs: ['source/elanous-agent', 'source/elanous-ready'], sshConnectTimeoutSec: 10, copyTimeoutSec: 60, timeoutSec: { tsc: 600, isolation: 900 }, slots: { beside: { gb: 11, coresEach: 5 }, ratchetPerHost: 1, ratchetInstallSec: expect.any(Number), memReserveGb: 16, memReserveGateSpotGb: 8, boxGb: 24, memGb: { tsc: 21, isolation: 3, ratchet: 9, gates: 4 }, waitSec: 120, pollSec: 15, probeCacheSec: 60 } });
    expect(() => parseLandChecksPolicy('schema: 1\nssh_connect_timeout_sec: 10\ncopy_timeout_sec: 60\ntimeout_sec: {tsc: 900, isolation: 900}\n')).toThrow('slots');
    expect(() => parseLandChecksPolicy('schema: 1\nssh_connect_timeout_sec: 10\ncopy_timeout_sec: 60\ntimeout_sec: {tsc: -1, isolation: 1}\n')).toThrow('timeout_sec.tsc');
  });
  test('no hosts does not create a bundle', () => {
    const { io, calls } = fake([]);
    const result = runRemoteCheck('isolation', { ...input, hosts: [] }, io, policy);
    expect(result.status).toBe('unmeasured'); expect(result.rc).toBe(2);
    expect(result.line).toBe('ISOLATION_PREFLIGHT result=unmeasured reason=no-hosts');
    expect(calls).toEqual([]);
  });
});

test('a tsc-only answer cannot certify the four checks on a merged train commit', () => {
  const { io, calls } = fake([
    { status: 0, stdout: 'TSC_PREFLIGHT result=passed', stderr: '' },
    { status: 0, stdout: 'TSC_PREFLIGHT result=passed fast=complete src=fixture', stderr: '' },
  ]);
  const result = runRemoteCheck('tsc', { ...input, fast: true }, io, policy);
  expect(result.tried.map(r => r.status)).toEqual(['unmeasured', 'passed']);
  for (const call of calls.filter(c => c.method === 'ssh')) {
    const args = call.args[1] as string[];
    expect(args.slice(0, 3)).toEqual([input.pr, input.head, input.main]);
    expect(args.at(-1)).toBe('fast');
  }
});
