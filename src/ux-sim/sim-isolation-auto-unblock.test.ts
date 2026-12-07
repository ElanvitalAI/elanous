// SIM-ISOLATION-AUTO-UNBLOCK — the sandbox command says how a run is isolated; the in-process fallback blocks proxy clients.
import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { APPARMOR_USERNS_SYSCTL, SIM_PROXY_BLOCK_ENV, sandboxedRunnerCommand, sandboxIsolationEvents } from './world.js';

describe('SIM-ISOLATION-AUTO-UNBLOCK', () => {
  test('the fallback env sends every proxy-honouring client to a closed local port and marks the run in-process', () => {
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) expect(SIM_PROXY_BLOCK_ENV[k]).toBe('http://127.0.0.1:9');
    expect(SIM_PROXY_BLOCK_ENV.NO_PROXY).toBe('localhost,127.0.0.1,::1');
    expect(SIM_PROXY_BLOCK_ENV.ELANOUS_SIM_WORLD_ISOLATION).toBe('in-process');
    expect(APPARMOR_USERNS_SYSCTL).toBe('kernel.apparmor_restrict_unprivileged_userns');
  });
  test('this host gets a runnable command with a declared isolation (never a throw on darwin/linux)', () => {
    if (process.platform !== 'darwin' && process.platform !== 'linux') return;
    // never touch the host from a test: no sudo sysctl (Terra #43750 r1)
    const prior = process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK;
    process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK = '1';
    let c: ReturnType<typeof sandboxedRunnerCommand>;
    try { c = sandboxedRunnerCommand(tmpdir(), process.cwd()); }
    finally { if (prior === undefined) delete process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK; else process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK = prior; }
    expect(['os', 'in-process']).toContain(c.isolation);
    if (c.isolation === 'in-process') expect(c.env?.ELANOUS_SIM_WORLD_ISOLATION).toBe('in-process');
    if (process.platform === 'darwin') expect(c).toMatchObject({ command: '/usr/bin/sandbox-exec', isolation: 'os' });
  });
  test('the summary events: a host lift is reported on its own · an in-process run says so · an OS run with no lift says nothing', () => {
    expect(sandboxIsolationEvents({ command: 'unshare', args: [], isolation: 'os' })).toEqual([]);
    expect(sandboxIsolationEvents({ command: 'unshare', args: [], isolation: 'os', lifted: 'L' })).toEqual([{ kind: 'isolation-auto-unblocked', detail: 'L' }]);
    expect(sandboxIsolationEvents({ command: 'bun', args: [], isolation: 'in-process', note: 'N', lifted: 'L' }))
      .toEqual([{ kind: 'isolation-auto-unblocked', detail: 'L' }, { kind: 'isolation-in-process', detail: 'N' }]);
  });
});
