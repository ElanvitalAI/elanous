import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAppOnTestMachine } from './drivers.js';

const originalPath = process.env.PATH;
const originalFetch = globalThis.fetch;
let dir = '';
afterEach(() => {
  process.env.PATH = originalPath;
  globalThis.fetch = originalFetch;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('SSH app start rejects an invalid commit before contacting the machine', async () => {
  dir = mkdtempSync(join(tmpdir(), 'playbook-invalid-'));
  const log = join(dir, 'calls');
  const ssh = join(dir, 'ssh');
  writeFileSync(ssh, `#!/bin/sh\nprintf called > '${log}'\n`);
  chmodSync(ssh, 0o755);
  process.env.PATH = `${dir}:${originalPath}`;
  await expect(startAppOnTestMachine({ machine: { id: 'mac', kind: 'mac', entry: { ssh: 'fake-host' } }, commit: 'unknown', runDir: '/tmp/run', home: '/tmp' }))
    .rejects.toThrow('not-measured: missing commit unknown');
  expect(() => readFileSync(log)).toThrow();
});

test('SSH app debugging and inspector forwards bind only to local loopback', async () => {
  dir = mkdtempSync(join(tmpdir(), 'playbook-ssh-'));
  const log = join(dir, 'calls');
  const ssh = join(dir, 'ssh');
  writeFileSync(ssh, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncase "$1" in -N) exec sleep 60 ;; esac\ncase "$2" in bash) echo 'APP_PID=101 SERVICE_PID=102 MOCK_PID=103 DEBUG_PORT=2001 INSPECTOR_PORT=2002 SERVICE_PORT=2003 ROOT=/tmp/run COMMIT=abcdef1' ;; esac\n`);
  chmodSync(ssh, 0o755);
  process.env.PATH = `${dir}:${originalPath}`;
  globalThis.fetch = Object.assign(async (..._args: Parameters<typeof fetch>): Promise<Response> => new Response('{}', { status: 200 }), { preconnect: originalFetch.preconnect });
  const app = await startAppOnTestMachine({ machine: { id: 'mac', kind: 'mac', entry: { ssh: 'fake-host' } }, commit: 'abcdef1', runDir: '/tmp/run', home: '/tmp' });
  try {
    for (let i = 0; i < 100; i++) {
      if ((readFileSync(log, 'utf8').match(/^-N /gm) ?? []).length === 2) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const calls = readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('-N '));
    expect(calls).toHaveLength(2);
    expect(calls).toContain(`-N -L 127.0.0.1:${app.debugPort}:127.0.0.1:2001 fake-host`);
    expect(calls).toContain(`-N -L 127.0.0.1:${app.inspectorPort}:127.0.0.1:2002 fake-host`);
    expect(app.commit).toBe('abcdef1');
    expect(app.servicePort).toBe(2003);
  } finally { await app.stop(); }
});
