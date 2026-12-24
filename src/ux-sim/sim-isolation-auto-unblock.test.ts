// SIM-ISOLATION-AUTO-UNBLOCK — the sandbox command says how a run is isolated; the in-process fallback blocks proxy clients.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
  test('the sandbox cannot bypass a sealed host file', () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-sealed-'));
    const file = join(root, 'sealed');
    try {
      writeFileSync(file, 'original'); chmodSync(file, 0o444);
      const prior = process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK;
      process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK = '1';
      let c: ReturnType<typeof sandboxedRunnerCommand>;
      try { c = sandboxedRunnerCommand(root, process.cwd()); }
      finally { if (prior === undefined) delete process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK; else process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK = prior; }
      const script = 'try { require("node:fs").writeFileSync(process.argv[1], "tampered"); process.exit(2); } catch (e) { if (e.code !== "EACCES") process.exit(3); }';
      const out = spawnSync(c.command, [...c.args, '-e', script, file], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, ...(c.env ?? {}) } });
      expect(out.status).toBe(0);
      expect(readFileSync(file, 'utf8')).toBe('original');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('os sandbox keeps 127.0.0.1 loopback reachable for local bridge scenes', () => {
    if (process.platform !== 'darwin' && process.platform !== 'linux') return;
    const prior = process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK;
    process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK = '1';
    let c: ReturnType<typeof sandboxedRunnerCommand>;
    try { c = sandboxedRunnerCommand(tmpdir(), process.cwd()); }
    finally { if (prior === undefined) delete process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK; else process.env.ELANOUS_SIM_NO_AUTO_UNBLOCK = prior; }
    if (c.isolation !== 'os') return;
    const script = 'import{createServer}from"node:http";const s=createServer((_,r)=>r.end("ok"));await new Promise(r=>s.listen(0,"127.0.0.1",r));const p=s.address().port;const res=await fetch(`http://127.0.0.1:${p}/`);if(res.status!==200||(await res.text())!=="ok")process.exit(2);s.close();';
    const out = spawnSync(c.command, [...c.args, '-e', script], { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, ...(c.env ?? {}) } });
    expect(out.status).toBe(0);
  });
});
