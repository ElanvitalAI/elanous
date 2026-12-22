import { setDefaultTimeout, afterEach, expect, spyOn, test } from 'bun:test';
import type { PrimaryFetch } from '../control-plane/remote-primary-candidates.js';
import { listMachineResources, runControlServe } from './control-cli.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_CONTROL_PORT, ensureControlTokens } from '../control-plane/server.js';
import { issueMemberToken, machineForToken } from '../control-plane/member-tokens.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { withSimClock } from '../ux-sim/fake-clock.js';
import { debug } from '../debug/log.js';
import { startControlServer } from '../control-plane/server.js';
import { writePrimaryJoin } from '../control-plane/primary.js';
import { readRoleLeaseAsync } from '../roles/role-lease-read.js';
import { readHqLease } from '../hq/hq.js';
import { fileLeaseStore } from '../hq/lease.js';

// Real Bun/CLI subprocesses can exceed Bun's 5 s test default under gate-pod load (spawn limit plus headroom).
setDefaultTimeout(60_000);

const roots: string[] = [];
const children: Array<ReturnType<typeof Bun.spawn>> = [];
const entry = resolve(import.meta.dir, '../../bin/elanous.mjs');
const cwd = resolve(import.meta.dir, '../..');

test('doctor machine query distinguishes a reachable empty registry from an unreadable registry', async () => {
  const queryToken = 'a'.repeat(64);
  const options = { primaryUrl: 'http://127.0.0.1:12345', queryToken };
  const calls: URL[] = [];
  const empty = await listMachineResources({ ...options, fetch: async (input, init) => {
    calls.push(input as URL);
    expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${queryToken}`);
    return Response.json({ resources: [] });
  } });
  expect(empty).toEqual([]);
  expect(calls[0]?.searchParams.get('kind')).toBe('machine');
  await expect(listMachineResources({ ...options, fetch: async () => { throw new Error('offline'); } })).rejects.toThrow('offline');
  await expect(listMachineResources({ ...options, fetch: async () => Response.json({ resources: 'bad' }) })).rejects.toThrow('invalid machine resource response');
  const isolated = root();
  // This assertion is about credentials, not a process-wide port override inherited from another test.
  await expect(listMachineResources({ root: isolated, port: String(DEFAULT_CONTROL_PORT) })).rejects.toThrow('control query token unavailable');
  expect(existsSync(join(isolated, 'control', 'tokens.json'))).toBe(false);
});

function root() {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-control-cli-'));
  roots.push(dir);
  return dir;
}
async function readStartupLine(reader: ReadableStreamDefaultReader<Uint8Array>, label: string): Promise<string> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        let text = '';
        while (!text.includes('\n')) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error(`control serve exited before startup line: ${text}`);
          text += new TextDecoder().decode(chunk.value);
        }
        return text.slice(0, text.indexOf('\n'));
      })(),
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error(label)), 15_000); }),
    ]);
  } finally { if (timeout) clearTimeout(timeout); }
}
function launch(dir: string, ...args: string[]) {
  const child = Bun.spawn(['bun', entry, `--test=${dir}`, ...args], {
    cwd, env: {
      ...process.env,
      // Child runners may inherit an unrelated host root; keep both axes pinned to this test fixture.
      HOME: dir,
      ELANOUS_STATE_DIR: dir,
      ELANOUS_CONFIG_DIR: dir,
      ELANOUS_CONTROL_PORT: '',
      ELANOUS_SUPPRESS_XDG_WARNING: '1',
    }, stdout: 'pipe', stderr: 'pipe',
  });
  children.push(child);
  return child;
}
async function realCommand(dir: string, ...args: string[]) {
  const child = launch(dir, ...args);
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}
async function command(dir: string, ...args: string[]) {
  const path = args[0] === 'resources'
    ? args[1]?.startsWith('-') || args.length === 1 ? args.slice(0, 1) : args.slice(0, 2)
    : args[1] === 'token' ? args.slice(0, 3)
      : args[1]?.startsWith('-') || args.length === 1 ? args.slice(0, 1) : args.slice(0, 2);
  const previousHome = process.env.HOME;
  process.env.HOME = dir;
  try {
    const result = await simCli(args, { stateRoot: dir, allowPaths: [path] });
    return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr };
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }
}
async function serve(dir: string) {
  const child = launch(dir, 'control', 'serve', '--port', '0');
  const reader = child.stdout.getReader();
  const line = await readStartupLine(reader, 'control serve startup timeout');
  reader.releaseLock();
  const port = /관제부 127\.0\.0\.1:(\d+) · 토큰 /.exec(line)?.[1];
  expect(port).toBeDefined();
  expect(line).toContain(join(dir, 'control', 'tokens.json'));
  for (const token of Object.values(ensureControlTokens(dir))) expect(line).not.toContain(token);
  return { child, port: port! };
}
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) child.kill('SIGTERM');
    await child.exited;
  }
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('real control status --json returns seven rows and the table distinguishes measurement states', async () => {
  const dir = root();
  const installRoot = join(dir, '.local', 'share', 'elanous');
  mkdirSync(installRoot, { recursive: true });
  const testCommit = 'a'.repeat(40);
  writeFileSync(join(installRoot, 'install.json'), JSON.stringify({ version: '0.0.0-test', commit: testCommit }));
  const result = await realCommand(dir, 'control', 'status', '--json');
  expect(result.code).toBe(0);
  const { rows } = JSON.parse(result.stdout) as { rows: Array<{ row: string; state: string; reason?: string }> };
  expect(rows).toHaveLength(7);
  expect(rows.map(r => r.row)).toEqual(['집', '판', '자원', '자격', '동결·몫', '루프', 'config']);
  expect(rows[1]).toMatchObject({ row: '판', state: 'ok', text: `설치본 0.0.0-test · ${testCommit}` });
  for (const row of rows.slice(2, 4)) expect(row).toMatchObject({ state: 'unmeasured', reason: expect.any(String) });
  const table = await realCommand(dir, 'control', 'status');
  expect(table.code).toBe(0);
  expect(table.stdout.trim().split('\n')).toHaveLength(7);
  expect(table.stdout).toContain(`판 · 정상 · 설치본 0.0.0-test · ${testCommit}`);
}, 120_000);

test('control status keeps a multiline freeze reason inside one table row', async () => {
  const dir = root();
  writeFileSync(join(dir, 'landing-freeze.json'), JSON.stringify({
    reason: '첫 줄\n둘째 줄\r셋째 줄\u001b[2J', startedAt: new Date().toISOString(), until: null, by: 'OP',
  }));
  const json = await command(dir, 'control', 'status', '--json');
  expect(json.code).toBe(0);
  const { rows } = JSON.parse(json.stdout) as { rows: Array<{ row: string; text: string }> };
  expect(rows).toHaveLength(7);
  expect(rows[4]).toMatchObject({ row: '동결·몫', text: expect.stringContaining('첫 줄\n둘째 줄\r셋째 줄\u001b[2J') });
  const table = await command(dir, 'control', 'status');
  expect(table.code).toBe(0);
  expect(table.stdout.trim().split(/\r?\n/)).toHaveLength(7);
  expect(table.stdout).toContain('동결·몫 · 주의 · 동결 켬 · 첫 줄\\n둘째 줄\\r셋째 줄\\u001b[2J');
  expect(table.stdout).not.toContain('\u001b');
}, 120_000);

test('control member without a machine join gives the join instruction and rc=2', async () => {
  const result = await command(root(), 'control', 'member', '--once');
  expect(result).toEqual({ code: 2, stdout: '', stderr: '먼저 `elanous control join` 을 치세요\n' });
});

test('control member --once registers a failed probe and resources where reports its loopback bind', async () => {
  const dir = root();
  const { port } = await serve(dir);
  const tokenFile = join(dir, 'member-credential');
  const issued = await command(dir, 'control', 'token', 'issue', 'fixture-node');
  expect(issued.code).toBe(0);
  writeFileSync(tokenFile, issued.stdout.trim());
  const joined = await command(dir, 'control', 'join', '--url', `http://127.0.0.1:${port}`, '--machine', 'fixture-node', '--token-file', tokenFile);
  expect(joined.code).toBe(0);
  const result = await command(dir, 'control', 'member', '--once', '--resource', 'image:registry=http://127.0.0.1:1',
    '--resource', 'image:mirror=http://127.0.0.1:2', '--resource', 'image:tail6=http://[fd7a:115c:a1e0::42]:1', '--json');
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ machine: 'fixture-node', resources: [
    { kind: 'image', name: 'registry', reachable: false, bind: 'loopback' },
    { kind: 'image', name: 'mirror', reachable: false, bind: 'loopback' },
    { kind: 'image', name: 'tail6', reachable: false, bind: 'tailnet' },
  ] });
  const onceTable = await command(dir, 'control', 'member', '--once', '--resource', 'image:registry=http://127.0.0.1:1');
  expect(onceTable.code).toBe(0);
  expect(onceTable.stdout).toContain('image · registry · http://127.0.0.1:1/ · loopback · false');
  const found = await command(dir, 'resources', 'where', 'registry', '--json');
  expect(found.code).toBe(0);
  expect(JSON.parse(found.stdout).resources).toMatchObject([{ machine: 'fixture-node', kind: 'image', name: 'registry', attrs: { reachable: false, bind: 'loopback' } }]);
  const table = await command(dir, 'resources', 'where', 'registry');
  expect(table.stdout).toContain('image · registry · fixture-node · http://127.0.0.1:1/');
  expect(table.stdout).toContain(' · loopback');
  const tail6 = await command(dir, 'resources', 'where', 'tail6', '--json');
  expect(tail6.code).toBe(0);
  expect(JSON.parse(tail6.stdout).resources).toMatchObject([{ machine: 'fixture-node', kind: 'image', name: 'tail6', attrs: { reachable: false, bind: 'tailnet' } }]);
  expect(result.stdout + result.stderr + onceTable.stdout + onceTable.stderr + found.stdout + found.stderr + table.stdout + table.stderr).not.toContain(issued.stdout.trim());
}, 20_000);

test('control member stays foreground and heartbeats until SIGTERM', async () => {
  const dir = root();
  const { port } = await serve(dir);
  const issued = await command(dir, 'control', 'token', 'issue', 'fixture-node');
  const tokenFile = join(dir, 'credential');
  writeFileSync(tokenFile, issued.stdout.trim());
  expect((await command(dir, 'control', 'join', '--url', `http://127.0.0.1:${port}`, '--machine', 'fixture-node', '--token-file', tokenFile)).code).toBe(0);
  const child = launch(dir, 'control', 'member', '--interval', '0.05', '--resource', 'image:registry=http://127.0.0.1:1');
  try {
    let found = false;
    for (let n = 0; n < 100; n++) {
      const rows = await fetch(`http://127.0.0.1:${port}/v1/resources`, { headers: { authorization: `Bearer ${issued.stdout.trim()}` } });
      const data = await rows.json() as { resources: Array<{ kind: string; name: string }> };
      if (data.resources.some(row => row.kind === 'image' && row.name === 'registry')) { found = true; break; }
      await Bun.sleep(50);
    }
    expect(found).toBe(true);
    const resourceUrl = `http://127.0.0.1:${port}/v1/resources?machine=fixture-node&name=registry`;
    const headers = { authorization: `Bearer ${issued.stdout.trim()}` };
    const initial = await (await fetch(resourceUrl, { headers })).json() as { resources: Array<{ observedAt: number }> };
    const firstObservedAt = initial.resources[0]!.observedAt;
    let heartbeat = false;
    for (let n = 0; n < 100; n++) {
      await Bun.sleep(50);
      const next = await (await fetch(resourceUrl, { headers })).json() as { resources: Array<{ observedAt: number }> };
      if (next.resources[0]!.observedAt > firstObservedAt) { heartbeat = true; break; }
    }
    expect(heartbeat).toBe(true);
    expect(child.exitCode).toBeNull();
  } finally { child.kill('SIGTERM'); expect(await child.exited).toBe(0); }
}, 20_000);

test('empty control port environment falls back to the default (not ephemeral)', async () => {
  const result = await command(root(), 'resources', 'list', '--json');
  expect(result.code).toBe(2);
  expect(result.stderr).toContain(`관제부에 닿지 못함(http://127.0.0.1:${DEFAULT_CONTROL_PORT}/v1/resources · `);
  expect(result.stdout).toBe('');
});

test('real CLI help reaches both registered command groups', async () => {
  const dir = root();
  const control = await command(dir, 'control', '--help');
  const resources = await command(dir, 'resources', '--help');
  expect(control.code).toBe(0);
  expect(control.stdout).toContain('serve');
  expect(control.stdout).toContain('join');
  expect(control.stdout).toContain('token');
  const serveHelp = await command(dir, 'control', 'serve', '--help');
  expect(serveHelp.stdout).toContain('--host <addr>');
  expect(serveHelp.stdout).toContain('--follow-lease');
  expect(serveHelp.stdout).toContain('--bucket <bucket>');
  const joinHelp = await command(dir, 'control', 'join', '--help');
  expect(joinHelp.stdout).toContain('--machine <name>');
  expect(joinHelp.stdout).toContain('--token-file <path>');
  expect(joinHelp.stdout).toContain('--token-stdin');
  expect(joinHelp.stdout).not.toMatch(/--(?:admin|member|query)-token/);
  expect(resources.code).toBe(0);
  expect(resources.stdout).toContain('where');
  expect(resources.stdout).toContain('list');
  expect(resources.stdout).toContain('ledger');
  expect(resources.stdout).toContain('reconcile');
});

test('control serve --host forwards a permitted host and rejects a public bind before startup', async () => {
  const dir = root();
  const invalid = await command(dir, 'control', 'serve', '--host', '0.0.0.0', '--port', '0');
  expect(invalid.code).toBe(2);
  expect(invalid.stderr).toContain('invalid control hostname');
  expect(invalid.stdout).toBe('');
  const child = launch(dir, 'control', 'serve', '--host', '127.0.0.1', '--port', '0');
  const reader = child.stdout.getReader();
  try {
    const line = await readStartupLine(reader, 'startup timeout');
    expect(line).toContain('관제부 127.0.0.1:');
  } finally { reader.releaseLock(); child.kill('SIGTERM'); await child.exited; }
});

test('control token issue preserves one-time stdout behavior; list and revoke never reveal it', async () => {
  const dir = root();
  const issued = await command(dir, 'control', 'token', 'issue', 'fixture-node');
  expect(issued.code).toBe(0);
  expect(issued.stdout).toMatch(/^[a-f0-9]{64}\n$/);
  const first = issued.stdout.trim();
  const listed = await command(dir, 'control', 'token', 'list');
  expect(listed.code).toBe(0);
  expect(listed.stdout).toMatch(/^fixture-node · \d{4}-\d\d-\d\dT.*Z\n$/);
  expect(listed.stdout).not.toContain(first);
  const replaced = await command(dir, 'control', 'token', 'issue', 'fixture-node');
  expect(replaced.stdout).toMatch(/^[a-f0-9]{64}\n$/);
  expect(replaced.stdout).not.toBe(issued.stdout);
  const revoked = await command(dir, 'control', 'token', 'revoke', 'fixture-node');
  expect(revoked.code).toBe(0);
  expect(revoked.stdout).toBe('');
  const empty = await command(dir, 'control', 'token', 'list');
  expect(empty.stdout).toBe('');
  const output = issued.stderr + replaced.stderr + listed.stdout + listed.stderr + revoked.stdout + revoked.stderr + empty.stdout + empty.stderr;
  expect(output).not.toContain(first);
  expect(output).not.toContain(replaced.stdout.trim());
  const invalid = await command(dir, 'control', 'token', 'issue', '../escape');
  expect(invalid.code).toBe(2);
  expect(invalid.stdout).toBe('');
}, 20_000);

test('control token issue --token-file writes one private credential without stdout or overwrite', async () => {
  const dir = root();
  const tokenFile = join(dir, 'host', 'tokens', 'msb1-member.token');
  const issued = await command(dir, 'control', 'token', 'issue', 'msb1', '--token-file', tokenFile);
  expect(issued).toEqual({ code: 0, stdout: '', stderr: '' });
  const token = readFileSync(tokenFile, 'utf8').trim();
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, 'host', 'tokens')).mode & 0o077).toBe(0);
  expect(machineForToken(token, dir)).toBe('msb1');

  const duplicate = await command(dir, 'control', 'token', 'issue', 'msb1', '--token-file', tokenFile);
  expect(duplicate.code).toBe(2);
  expect(duplicate.stdout).toBe('');
  expect(readFileSync(tokenFile, 'utf8').trim()).toBe(token);
  expect(machineForToken(token, dir)).toBe('msb1');

  const relative = await command(dir, 'control', 'token', 'issue', 'minih', '--token-file', 'relative.token');
  expect(relative.code).toBe(2);
  expect(relative.stdout).toBe('');
  expect((await command(dir, 'control', 'token', 'list')).stdout).toMatch(/^msb1 · /);
}, 20_000);

test('real CLI serves in foreground, stops on SIGTERM, and query token is required', async () => {
  const dir = root();
  const { child, port } = await serve(dir);
  const url = `http://127.0.0.1:${port}/v1/resources`;
  expect((await fetch(url)).status).toBe(401);
  const query = ensureControlTokens(dir).query;
  expect((await fetch(url, { headers: { Authorization: `Bearer ${query}` } })).status).toBe(200);
  child.kill('SIGTERM');
  expect(await child.exited).toBe(0);
  await expect(fetch(url)).rejects.toThrow();
});

test('real CLI --follow-lease reports its bucket and keeps serving when GCS cannot be read', async () => {
  const dir = root();
  const child = Bun.spawn([process.execPath, entry, `--test=${dir}`, 'control', 'serve', '--port', '0', '--follow-lease', '--bucket', 'gs://example-bucket'], {
    cwd, env: { ...process.env, PATH: '/usr/bin:/bin', HOME: dir, ELANOUS_STATE_DIR: dir, ELANOUS_CONFIG_DIR: dir, ELANOUS_CONTROL_PORT: '', ELANOUS_SUPPRESS_XDG_WARNING: '1' },
    stdout: 'pipe', stderr: 'pipe',
  });
  children.push(child);
  const reader = child.stdout.getReader();
  try {
    const line = await readStartupLine(reader, 'follow-lease startup timeout');
    expect(line).toContain('임대 따름 · gs://example-bucket · 나=');
    const port = /관제부 127\.0\.0\.1:(\d+)/.exec(line)![1]!;
    const primary = await fetch(`http://127.0.0.1:${port}/v1/primary`, { signal: AbortSignal.timeout(30_000) });
    expect(primary.status).toBe(200);
    expect(await primary.json()).toEqual({ holder: null, generation: null, known: false });
    const denied = await fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ensureControlTokens(dir).member}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'unmeasured', kind: 'instance', machine: 'mbp', name: 'unmeasured', attrs: {}, ttlMs: 30_000 }),
    });
    expect(denied.status).toBe(409);
    expect(await denied.json()).toEqual({ error: 'not-primary', holder: null, generation: null });
    expect(child.exitCode).toBeNull();
  } finally { reader.releaseLock(); child.kill('SIGTERM'); await child.exited; }
}, 45_000);

test('control serve defaults to configured role lease: present, absent, unsupported expiry metadata and read failure', async () => {
  const dir = root();
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousBucket = process.env.ELANOUS_BACKUP_BUCKET;
  process.env.ELANOUS_STATE_DIR = dir;
  process.env.ELANOUS_BACKUP_BUCKET = 'gs://example-bucket';
  const lines: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(line => { lines.push(String(line)); });
  const warnings: string[] = [];
  const warn = spyOn(console, 'error').mockImplementation(line => { warnings.push(String(line)); });
  const events = spyOn(debug, 'log').mockImplementation(() => {});
  const cases = [
    { name: 'present', read: () => ({ kind: 'present' as const, doc: { holder: 'mbp', generation: 7, state: 'held' as const, renewedAt: 123 } }), known: true, status: 200 },
    { name: 'absent', read: () => ({ kind: 'absent' as const }), known: false, status: 409 },
    { name: 'unsupported-expiry-metadata', read: (bucket: string) => {
      const replies = [
        { code: 0, stdout: '5', said: '' },
        { code: 0, stdout: JSON.stringify({ holder: 'mbp', generation: 7, state: 'held', renewedAt: 123, expiresAt: 124 }), said: '' },
        { code: 0, stdout: '5', said: '' },
      ];
      return readRoleLeaseAsync(bucket, { run: async () => replies.shift()! });
    }, known: false, status: 409 },
    { name: 'read failure', read: (): never => { throw new Error('permission denied'); }, known: false, status: 409 },
  ];
  try {
    for (const scenario of cases) {
      const controller = new AbortController();
      const active = runControlServe({ port: '0', machine: 'mbp', read: scenario.read, signal: controller.signal });
      try {
        const line = lines.shift()!;
        expect(line, scenario.name).toContain('임대 따름 · gs://example-bucket');
        const port = line.match(/관제부 127\.0\.0\.1:(\d+)/)![1]!;
        const primary = await fetch(`http://127.0.0.1:${port}/v1/primary`);
        expect((await primary.json() as { known: boolean }).known, scenario.name).toBe(scenario.known);
        const registered = await fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
          method: 'POST', headers: { authorization: `Bearer ${ensureControlTokens(dir).member}`, 'content-type': 'application/json' },
          body: JSON.stringify({ id: scenario.name, kind: 'instance', machine: 'mbp', name: scenario.name, attrs: {}, ttlMs: 30_000 }),
        });
        expect(registered.status, scenario.name).toBe(scenario.status);
      } finally { controller.abort(); await active; }
    }
    expect(warnings).toEqual(['관제부 primary 임대 미측정: client-side expiration is not supported', '관제부 primary 임대 미측정: permission denied']);
    expect(events).toHaveBeenCalledWith('control.primary', 'lease-observed', {
      source: 'gcs', bucket: 'gs://example-bucket', url: null, machine: 'mbp', kind: 'unmeasured', holder: null, generation: null, reason: 'permission denied',
    });
  } finally {
    events.mockRestore();
    warn.mockRestore();
    log.mockRestore();
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousBucket === undefined) delete process.env.ELANOUS_BACKUP_BUCKET;
    else process.env.ELANOUS_BACKUP_BUCKET = previousBucket;
  }
}, 15_000);

test('control serve stops writes when the GCS lease object expires at the storage boundary', async () => {
  const dir = root();
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousBucket = process.env.ELANOUS_BACKUP_BUCKET;
  process.env.ELANOUS_STATE_DIR = dir;
  process.env.ELANOUS_BACKUP_BUCKET = 'gs://example-bucket';
  const lines: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(line => { lines.push(String(line)); });
  try {
    await withSimClock(Date.now(), async clock => {
      const expiresAt = clock.now() + 1_000;
      const commands: string[][] = [];
      const read = (bucket: string) => readRoleLeaseAsync(bucket, { run: async args => {
        commands.push(args);
        if (clock.now() >= expiresAt) return { code: 1, stdout: '', said: 'The following URLs matched no objects or files' };
        if (args[1] === 'cat') return { code: 0, stdout: JSON.stringify({ holder: 'mbp', generation: 7,
          state: 'held', renewedAt: clock.now() }), said: '' };
        return { code: 0, stdout: '5', said: '' };
      } });
      const controller = new AbortController();
      const active = runControlServe({ port: '0', machine: 'mbp', read, signal: controller.signal });
      try {
        const port = lines.shift()!.match(/관제부 127\.0\.0\.1:(\d+)/)![1]!;
        const register = () => fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
          method: 'POST', headers: { authorization: `Bearer ${ensureControlTokens(dir).member}`, 'content-type': 'application/json' },
          body: JSON.stringify({ id: 'gcs-expiry', kind: 'instance', machine: 'mbp', name: 'gcs-expiry', attrs: {}, ttlMs: 30_000 }),
        });
        expect((await register()).status).toBe(200);
        const before = commands.length;
        clock.tick(1_001);
        const warm = await fetch(`http://127.0.0.1:${port}/v1/workers/pod`, {
          method: 'POST', headers: { authorization: `Bearer ${issueMemberToken('mbp', dir)}`, 'content-type': 'application/json' },
          body: JSON.stringify({ workerId: 'warm-mbp-expired-standard-1', machine: 'mbp', podUid: 'pod-expired',
            key: { context: 'mbp', imageDigest: 'sha256:image', lockHash: 'lock', architecture: 'arm64' }, ttlMs: 30_000 }),
        });
        expect(warm.status).toBe(409);
        // A non-worker write must be fenced immediately, within the old 10 s cache window.
        expect((await register()).status).toBe(409);
        expect(commands.slice(before)).toEqual(Array.from({ length: 2 }, () => ['storage', 'objects', 'describe',
          'gs://example-bucket/lease/control-primary.json', '--format=value(generation)']));
      } finally { controller.abort(); await active; }
    });
  } finally {
    log.mockRestore();
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousBucket === undefined) delete process.env.ELANOUS_BACKUP_BUCKET;
    else process.env.ELANOUS_BACKUP_BUCKET = previousBucket;
  }
}, 15_000);

test('control-serve-lease-default-sim: remote HQ primary permits only its holder and fails closed on loss or denied token', async () => {
  const hqRoot = root();
  const workerRoot = root();
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousBucket = process.env.ELANOUS_BACKUP_BUCKET;
  process.env.ELANOUS_STATE_DIR = workerRoot;
  delete process.env.ELANOUS_BACKUP_BUCKET;
  let holder: string | null = 'mbp';
  let known = true;
  const hq = startControlServer({ root: hqRoot, port: 0, leaseView: { async get() {
    return { holder, generation: known ? 4 : null, iAmHolder: holder === 'mbp', known };
  } } });
  const tokenFile = join(workerRoot, 'hq-member-token');
  const token = issueMemberToken('aws1', hqRoot);
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  const lines: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(line => { lines.push(String(line)); });
  const warnings: string[] = [];
  const warn = spyOn(console, 'error').mockImplementation(line => { warnings.push(String(line)); });
  const controller = new AbortController();
  const active = runControlServe({ port: '0', machine: 'aws1', followRemotePrimary: hq.url,
    primaryTokenFile: tokenFile, signal: controller.signal });
  try {
    const line = lines.shift()!;
    expect(line).toContain('원격 primary 따름');
    const port = line.match(/관제부 127\.0\.0\.1:(\d+)/)![1]!;
    const register = () => fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
      method: 'POST', headers: { authorization: `Bearer ${ensureControlTokens(workerRoot).member}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'remote', kind: 'instance', machine: 'aws1', name: 'remote', attrs: {}, ttlMs: 30_000 }),
    });
    expect((await register()).status).toBe(200);
    const warm = await fetch(`http://127.0.0.1:${port}/v1/workers/pod`, {
      method: 'POST', headers: { authorization: `Bearer ${issueMemberToken('aws1', workerRoot)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ workerId: 'warm-aws1-standard-instance-1', machine: 'aws1', podUid: 'pod-1',
        key: { context: 'aws1', imageDigest: 'sha256:image', lockHash: 'lock', architecture: 'arm64' }, ttlMs: 30_000 }),
    });
    expect(warm.status).toBe(200);
    const followerToken = issueMemberToken('observer', workerRoot);
    const advertised = await fetch(`http://127.0.0.1:${port}/v1/primary/authorized`, {
      headers: { authorization: `Bearer ${followerToken}` },
    });
    expect(await advertised.json()).toMatchObject({ holder: 'mbp', known: true, serving: false });
    writeFileSync(tokenFile, `${'f'.repeat(64)}\n`, { mode: 0o600 });
    expect((await register()).status).toBe(409); // no 10-second stale authority window
    writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
    await withSimClock(Date.now(), async clock => {
      holder = 'other';
      clock.tick(10_050);
      expect((await register()).status).toBe(409);
      expect(await (await fetch(`http://127.0.0.1:${port}/v1/primary`)).json()).toEqual({ holder: null, generation: null, known: false });
      holder = null; known = false;
      clock.tick(10_050);
      expect((await register()).status).toBe(409);
      expect(await (await fetch(`http://127.0.0.1:${port}/v1/primary`)).json()).toEqual({ holder: null, generation: null, known: false });
      holder = 'mbp'; known = true;
      writeFileSync(tokenFile, `${'f'.repeat(64)}\n`, { mode: 0o600 });
      clock.tick(10_050);
      expect((await register()).status).toBe(409);
      writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
      hq.stop();
      clock.tick(10_050);
      expect((await register()).status).toBe(409);
    });
    expect(warnings).toContain('관제부 primary 임대 미측정: HQ primary unknown or expired');
    expect(warnings).toContain('관제부 primary 임대 미측정: HQ control is not the primary holder');
    expect(warnings).toContain('관제부 primary 임대 미측정: HQ primary HTTP 401');
  } finally {
    controller.abort(); await active; hq.stop(); log.mockRestore(); warn.mockRestore();
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousBucket === undefined) delete process.env.ELANOUS_BACKUP_BUCKET;
    else process.env.ELANOUS_BACKUP_BUCKET = previousBucket;
  }
}, 15_000);

test('cloud join private member credential automatically wires control serve to remote HQ primary', async () => {
  const hqRoot = root();
  const workerRoot = root();
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousBucket = process.env.ELANOUS_BACKUP_BUCKET;
  process.env.ELANOUS_STATE_DIR = workerRoot;
  delete process.env.ELANOUS_BACKUP_BUCKET;
  const hq = startControlServer({ root: hqRoot, port: 0, leaseView: { async get() {
    return { holder: 'mbp', generation: 3, iAmHolder: true, known: true };
  } } });
  writePrimaryJoin({ url: hq.url, tokens: { member: issueMemberToken('aws1', hqRoot) } }, workerRoot);
  const lines: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(line => { lines.push(String(line)); });
  const controller = new AbortController();
  const active = runControlServe({ port: '0', machine: 'aws1', signal: controller.signal });
  try {
    const line = lines.shift()!;
    expect(line).toContain('원격 primary 따름');
    const port = line.match(/관제부 127\.0\.0\.1:(\d+)/)![1]!;
    expect(await (await fetch(`http://127.0.0.1:${port}/v1/primary`)).json()).toEqual({ holder: 'mbp', generation: 3, known: true });
    const registered = await fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
      method: 'POST', headers: { authorization: `Bearer ${ensureControlTokens(workerRoot).member}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'joined', kind: 'instance', machine: 'aws1', name: 'joined', attrs: {}, ttlMs: 30_000 }),
    });
    expect(registered.status).toBe(200);
    expect((await fetch(`${hq.url}/v1/primary/authorized`)).status).toBe(401);
  } finally {
    controller.abort(); await active; hq.stop(); log.mockRestore();
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousBucket === undefined) delete process.env.ELANOUS_BACKUP_BUCKET;
    else process.env.ELANOUS_BACKUP_BUCKET = previousBucket;
  }
}, 15_000);

test('control serve follows the advertised HQ holder across a move and fences when all advertisements fail', async () => {
  const dir = root();
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousBucket = process.env.ELANOUS_BACKUP_BUCKET;
  process.env.ELANOUS_STATE_DIR = dir;
  delete process.env.ELANOUS_BACKUP_BUCKET;
  const candidates = [
    { machine: 'mbp', url: 'https://mbp.example:8413', token: 'a'.repeat(64) },
    { machine: 'msb1', url: 'https://msb1.example:8413', token: 'b'.repeat(64) },
  ];
  const candidatesFile = join(dir, 'primary-candidates.json');
  writeFileSync(candidatesFile, JSON.stringify(candidates), { mode: 0o600 });
  let holder = 'mbp';
  let generation = 7;
  let oldOffline = false;
  let newOffline = false;
  const fetchPrimary: PrimaryFetch = async (input, init) => {
    const machine = String(input).includes('msb1') ? 'msb1' : 'mbp';
    expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${machine === 'mbp' ? candidates[0]!.token : candidates[1]!.token}`);
    if (machine === 'mbp' && oldOffline || machine === 'msb1' && newOffline) throw new Error('offline');
    return Response.json({ holder, generation, known: true, serving: holder === machine });
  };
  const logs: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(line => { logs.push(String(line)); });
  const controller = new AbortController();
  const active = runControlServe({ port: '0', machine: 'aws1', primaryCandidatesFile: candidatesFile, fetchPrimary, signal: controller.signal });
  try {
    for (let i = 0; !logs.length && i < 100; i++) await Bun.sleep(10);
    const port = /관제부 127\.0\.0\.1:(\d+)/.exec(logs[0] ?? '')?.[1];
    expect(port).toBeDefined();
    const register = () => fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
      method: 'POST', headers: { authorization: `Bearer ${ensureControlTokens(dir).member}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'moving', kind: 'instance', machine: 'aws1', name: 'moving', attrs: {}, ttlMs: 30_000 }),
    });
    expect((await register()).status).toBe(200);
    holder = 'msb1'; generation = 8;
    expect((await register()).status).toBe(200);
    oldOffline = true;
    expect((await register()).status).toBe(200);
    oldOffline = false; newOffline = true; holder = 'mbp'; generation = 7;
    expect((await register()).status).toBe(409);
    expect(JSON.parse(readFileSync(join(dir, 'control', 'primary-generation.json'), 'utf8'))).toBe(8);
    oldOffline = true;
    expect((await register()).status).toBe(409);
  } finally {
    controller.abort(); await active; log.mockRestore();
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousBucket === undefined) delete process.env.ELANOUS_BACKUP_BUCKET;
    else process.env.ELANOUS_BACKUP_BUCKET = previousBucket;
  }
}, 15_000);

test('concurrent registration cannot accept an older HQ generation after the newer one is recorded', async () => {
  const dir = root();
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousBucket = process.env.ELANOUS_BACKUP_BUCKET;
  process.env.ELANOUS_STATE_DIR = dir;
  delete process.env.ELANOUS_BACKUP_BUCKET;
  const file = join(dir, 'candidates.json');
  writeFileSync(file, JSON.stringify([
    { machine: 'mbp', url: 'https://mbp.example:8413', token: 'a'.repeat(64) },
    { machine: 'msb1', url: 'https://msb1.example:8413', token: 'b'.repeat(64) },
  ]), { mode: 0o600 });
  const delayed: Array<(response: Response) => void> = [];
  let calls = 0;
  const fetchPrimary: PrimaryFetch = async input => {
    const index = calls++;
    if (index < 2) return new Promise<Response>(resolve => { delayed.push(resolve); });
    return Response.json({ holder: 'msb1', generation: 8, known: true, serving: String(input).includes('msb1') });
  };
  const logs: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(line => { logs.push(String(line)); });
  const controller = new AbortController();
  const active = runControlServe({ port: '0', machine: 'aws1', primaryCandidatesFile: file, fetchPrimary, signal: controller.signal });
  try {
    for (let i = 0; !logs.length && i < 100; i++) await Bun.sleep(10);
    const port = /관제부 127\.0\.0\.1:(\d+)/.exec(logs[0] ?? '')?.[1];
    expect(port).toBeDefined();
    const register = (id: string) => fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
      method: 'POST', headers: { authorization: `Bearer ${ensureControlTokens(dir).member}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id, kind: 'instance', machine: 'aws1', name: id, attrs: {}, ttlMs: 30_000 }),
    });
    const old = register('old');
    for (let i = 0; delayed.length < 2 && i < 100; i++) await Bun.sleep(1);
    expect(delayed).toHaveLength(2);
    expect((await register('new')).status).toBe(200);
    delayed[0]!(Response.json({ holder: 'mbp', generation: 7, known: true, serving: true }));
    delayed[1]!(Response.json({ holder: 'mbp', generation: 7, known: true, serving: false }));
    expect((await old).status).toBe(409);
  } finally {
    controller.abort(); await active; log.mockRestore();
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousBucket === undefined) delete process.env.ELANOUS_BACKUP_BUCKET;
    else process.env.ELANOUS_BACKUP_BUCKET = previousBucket;
  }
}, 15_000);

test('explicit remote primary cannot reuse a joined token for a different URL', async () => {
  const dir = root();
  const previousRoot = process.env.ELANOUS_STATE_DIR;
  const previousBucket = process.env.ELANOUS_BACKUP_BUCKET;
  const previousExitCode = process.exitCode;
  process.env.ELANOUS_STATE_DIR = dir;
  delete process.env.ELANOUS_BACKUP_BUCKET;
  writePrimaryJoin({ url: 'https://hq.example', tokens: { member: 'a'.repeat(64) } }, dir);
  const errors: string[] = [];
  const error = spyOn(console, 'error').mockImplementation(line => { errors.push(String(line)); });
  try {
    await runControlServe({ port: '0', machine: 'aws1', followRemotePrimary: 'https://different.example' });
    expect(process.exitCode).toBe(2);
    expect(errors).toContain('원격 primary member 토큰 파일이 필요함 (--primary-token-file)');
    expect(errors.join('\n')).not.toContain('a'.repeat(64));
    await runControlServe({ port: '0', machine: 'aws1', followRemotePrimary: 'http://100.64.1.2:61235' });
    expect(errors).toContain('원격 primary URL은 HTTPS여야 함 (로컬 루프백 제외)');
  } finally {
    error.mockRestore(); process.exitCode = previousExitCode ?? 0;
    if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousRoot;
    if (previousBucket === undefined) delete process.env.ELANOUS_BACKUP_BUCKET;
    else process.env.ELANOUS_BACKUP_BUCKET = previousBucket;
  }
});

test('real CLI --no-follow-lease explicitly disables a configured bucket', async () => {
  const dir = root();
  const previousBucket = process.env.ELANOUS_BACKUP_BUCKET;
  process.env.ELANOUS_BACKUP_BUCKET = 'gs://example-bucket';
  const child = launch(dir, 'control', 'serve', '--port', '0', '--no-follow-lease');
  const reader = child.stdout.getReader();
  try {
    const line = await readStartupLine(reader, 'no-follow-lease startup timeout');
    expect(line).not.toContain('임대 따름');
  } finally {
    reader.releaseLock(); child.kill('SIGTERM'); await child.exited;
    if (previousBucket === undefined) delete process.env.ELANOUS_BACKUP_BUCKET;
    else process.env.ELANOUS_BACKUP_BUCKET = previousBucket;
  }
}, 45_000);

test('control serve follows the lease only when opted in', async () => {
  const dir = root();
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = dir;
  const logs: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(line => { logs.push(String(line)); });
  let readCount = 0;
  let holder = 'fixture-node';
  const read = async () => { readCount++; return { kind: 'present' as const, doc: { holder, generation: holder === 'mbp' ? 8 : 7, state: 'held' as const, renewedAt: 123 } }; };
  const register = (port: string) => fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
    method: 'POST', headers: { Authorization: `Bearer ${ensureControlTokens(dir).member}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'i1', kind: 'instance', machine: 'mbp', name: 'demo', attrs: {}, ttlMs: 30000 }),
  });
  // ⛔ process.emit('SIGTERM') 를 쓰지 않는다 — 같은 러너의 로그 저장소 처리기가 진짜 SIGTERM 을 자기에게 다시 보내 러너가 죽는다.
  const launchInProcess = async (followLease: boolean) => {
    const controller = new AbortController();
    const active = runControlServe({ port: '0', followLease, bucket: followLease ? 'gs://example-bucket' : 'ignored-without-follow-lease', read, machine: 'mbp', signal: controller.signal });
    const stop = async () => { controller.abort(); await active; };
    try {
      expect(logs).toHaveLength(1);
      const line = logs.shift()!;
      expect(line).toContain('관제부 127.0.0.1:');
      return { active, stop, port: /관제부 127\.0\.0\.1:(\d+)/.exec(line)![1]!, line };
    } catch (error) { await stop(); throw error; }
  };
  try {
    const followed = await launchInProcess(true);
    try {
      expect(followed.line).toContain('임대 따름 · gs://example-bucket · 나=mbp');
      const primary = await fetch(`http://127.0.0.1:${followed.port}/v1/primary`);
      expect(await primary.json()).toEqual({ holder: 'fixture-node', generation: 7, known: true });
      expect(primary.headers.get('x-primary-generation')).toBe('7');
      const denied = await register(followed.port);
      expect(denied.status).toBe(409);
      expect(denied.headers.get('x-primary-generation')).toBe('7');
      expect(await denied.json()).toEqual({ error: 'not-primary', holder: 'fixture-node', generation: 7 });
      expect(readCount).toBeGreaterThan(0);
      holder = 'mbp';
      const accepted = await register(followed.port);
      expect(accepted.status).toBe(200);
      expect(accepted.headers.get('x-primary-generation')).toBe('8');
      expect((await accepted.json() as { name: string }).name).toBe('demo');
    } finally { await followed.stop(); }
    const legacy = await launchInProcess(false);
    try {
      expect(legacy.line).not.toContain('임대 따름');
      const allowed = await register(legacy.port);
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('x-primary-generation')).toBeNull();
      expect((await allowed.json() as { name: string }).name).toBe('demo');
      expect(readCount).toBe(3);
    } finally { await legacy.stop(); }
  } finally {
    log.mockRestore();
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
  }
}, 15_000);

async function withHqControl(readHq: NonNullable<Parameters<typeof runControlServe>[0]['readHq']>,
  check: (port: string, dir: string) => Promise<void>): Promise<void> {
  const dir = root();
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = dir;
  const lines: string[] = [];
  const log = spyOn(console, 'log').mockImplementation(line => { lines.push(String(line)); });
  const controller = new AbortController();
  const active = runControlServe({ port: '0', followHqLease: true, machine: 'role-alias', hqHostName: 'mbp', readHq, signal: controller.signal });
  try {
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).toContain('HQ 임대 따름 · 나=mbp');
    await check(/관제부 127\.0\.0\.1:(\d+)/.exec(line)![1]!, dir);
  } finally {
    controller.abort();
    await active;
    log.mockRestore();
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
  }
}

const warmWorker = { workerId: 'warm-1', machine: 'mbp', podUid: 'warm-pod-uid-1',
  key: { context: 'mbp', imageDigest: 'sha256:image', lockHash: 'lock', architecture: 'arm64' }, ttlMs: 30_000 };
const registerWarm = (port: string, dir: string) => fetch(`http://127.0.0.1:${port}/v1/workers/pod`, {
  method: 'POST', headers: { authorization: `Bearer ${issueMemberToken('mbp', dir)}`, 'content-type': 'application/json' },
  body: JSON.stringify(warmWorker),
});

test('control serve HQ lease holder=this host permits warm worker registration', async () => {
  await withHqControl(() => ({ record: { holder: 'mbp', generation: 4, acquiredAt: 1, renewedAt: 2, ttlSeconds: 60 }, ageSeconds: 0, expired: false }),
    async (port, dir) => {
      const response = await registerWarm(port, dir);
      expect(response.status).toBe(200);
      expect(response.headers.get('x-primary-generation')).toBe('4');
    });
});

test('control serve fences a non-worker write on the first request after HQ lease loss', async () => {
  let holder = 'mbp';
  const readHq = () => ({ record: { holder, generation: 4, acquiredAt: 1, renewedAt: 2, ttlSeconds: 60 },
    ageSeconds: 0, expired: false });
  await withHqControl(readHq, async (port, dir) => {
    const register = () => fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
      method: 'POST', headers: { authorization: `Bearer ${ensureControlTokens(dir).member}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'hq-handoff', kind: 'instance', machine: 'mbp', name: 'hq-handoff', attrs: {}, ttlMs: 30_000 }),
    });
    expect((await register()).status).toBe(200);
    holder = 'msb1';
    const denied = await register();
    expect(denied.status).toBe(409);
    expect(await denied.json()).toEqual({ error: 'not-primary', holder: 'msb1', generation: 4 });
  });
});

test('control serve HQ lease unreadable rejects warm worker registration', async () => {
  await withHqControl(() => { throw new Error('unreadable'); }, async (port, dir) => {
    const response = await registerWarm(port, dir);
    expect(response.status).toBe(409);
  });
});

test('control serve reads an actually expired HQ lease file and rejects warm worker registration', async () => {
  const leaseRoot = root();
  const leasePath = join(leaseRoot, 'hq-lease.json');
  writeFileSync(leasePath, JSON.stringify({ holder: 'mbp', generation: 4, acquiredAt: 90, renewedAt: 100, ttlSeconds: 60 }));
  let now = 150;
  const read = () => readHqLease({ store: fileLeaseStore(leasePath, () => now),
    hostPath: join(leaseRoot, 'host'), config: { hostName: 'mbp' } });
  expect(read()).toMatchObject({ record: { holder: 'mbp', generation: 4 }, expired: false });
  await withHqControl(read, async (port, dir) => {
    const token = issueMemberToken('aws1', dir);
    const primary = () => fetch(`http://127.0.0.1:${port}/v1/primary/authorized`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(await (await primary()).json()).toMatchObject({ known: true, serving: true });
    now = 161; // Transition before the normal 10-second cache refresh.
    expect(read()).toMatchObject({ expired: true });
    expect(await (await primary()).json()).toMatchObject({ known: false, serving: false });
    expect((await registerWarm(port, dir)).status).toBe(409);
    const workerRoot = root();
    const previousRoot = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = workerRoot;
    const tokenFile = join(workerRoot, 'hq-token');
    writeFileSync(tokenFile, `${issueMemberToken('aws1', dir)}\n`, { mode: 0o600 });
    const lines: string[] = [];
    const log = spyOn(console, 'log').mockImplementation(line => { lines.push(String(line)); });
    const controller = new AbortController();
    const active = runControlServe({ port: '0', machine: 'aws1', followRemotePrimary: `http://127.0.0.1:${port}`,
      primaryTokenFile: tokenFile, signal: controller.signal });
    try {
      const workerPort = lines.shift()!.match(/관제부 127\.0\.0\.1:(\d+)/)![1]!;
      const response = await fetch(`http://127.0.0.1:${workerPort}/v1/resources/register`, {
        method: 'POST', headers: { authorization: `Bearer ${ensureControlTokens(workerRoot).member}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'expired-hq', kind: 'instance', machine: 'aws1', name: 'expired-hq', attrs: {}, ttlMs: 30_000 }),
      });
      expect(response.status).toBe(409);
    } finally {
      controller.abort(); await active; log.mockRestore();
      process.env.ELANOUS_STATE_DIR = previousRoot;
    }
  });
});

test('control serve HQ lease held by another host rejects warm worker registration', async () => {
  await withHqControl(() => ({ record: { holder: 'fixture-node', generation: 5, acquiredAt: 1, renewedAt: 2, ttlSeconds: 60 }, ageSeconds: 0, expired: false }),
    async (port, dir) => {
      const response = await registerWarm(port, dir);
      expect(response.status).toBe(409);
    });
});

test('real CLI also stops on SIGINT', async () => {
  const { child, port } = await serve(root());
  child.kill('SIGINT');
  expect(await child.exited).toBe(0);
  await expect(fetch(`http://127.0.0.1:${port}/v1/resources`)).rejects.toThrow();
});

test('member registration is visible through where and list; JSON final line includes ageMs', async () => {
  const dir = root();
  const { port } = await serve(dir);
  const tokens = ensureControlTokens(dir);
  const response = await fetch(`http://127.0.0.1:${port}/v1/resources/register`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens.member}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'i1', kind: 'instance', machine: 'local', name: 'demo', endpoint: 'http://local', attrs: {}, ttlMs: 30000 }),
  });
  expect(response.status).toBe(200);
  const found = await command(dir, 'resources', 'where', 'demo', '--port', port, '--json');
  expect(found.code).toBe(0);
  expect(found.stdout.trim().split('\n').at(-1)).toBeTruthy();
  const record = JSON.parse(found.stdout.trim().split('\n').at(-1)!) as { resources: Array<{ name: string; ageMs: number }> };
  expect(record.resources).toHaveLength(1);
  expect(record.resources[0]!.name).toBe('demo');
  expect(record.resources[0]!.ageMs).toBeGreaterThanOrEqual(0);
  const byKind = await command(dir, 'resources', 'where', 'instance', '--port', port, '--json');
  expect(JSON.parse(byKind.stdout).resources).toHaveLength(1);
  const list = await command(dir, 'resources', 'list', '--kind', 'instance', '--port', port);
  expect(list.code).toBe(0);
  expect(list.stdout).toMatch(/instance · demo · local · http:\/\/local · \d+ms · false/);
  const unfiltered = await command(dir, 'resources', 'list', '--port', port, '--json');
  expect(unfiltered.code).toBe(0);
  expect(JSON.parse(unfiltered.stdout).resources).toHaveLength(1);
  const absent = await command(dir, 'resources', 'list', '--kind', 'machine', '--port', port, '--json');
  expect(JSON.parse(absent.stdout)).toEqual({ resources: [] });
  for (const token of Object.values(tokens)) {
    expect(found.stdout + found.stderr + list.stdout + list.stderr).not.toContain(token);
  }
}, 20_000);

test('joined Primary CLI queries use its member token without creating local credentials', async () => {
  const dir = root();
  const credential = 'c'.repeat(64);
  const tokenFile = join(dir, 'credential');
  writeFileSync(tokenFile, `${credential}\n`);
  const peer = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req) {
      if (req.headers.get('authorization') !== `Bearer ${credential}`) return new Response(null, { status: 401 });
      return Response.json({ resources: [{ kind: 'instance', name: 'remote-demo', machine: 'peer', ageMs: 4, expired: false }] });
    },
  });
  try {
    for (const flag of ['--admin-token', '--member-token', '--query-token']) {
      const rejected = await command(dir, 'control', 'join', '--url', peer.url.href, '--machine', 'fixture-node', flag, credential);
      expect(rejected).toEqual({ code: 2, stdout: '', stderr: '토큰은 인자로 받지 않습니다 — `--token-file` 또는 `--token-stdin`\n' });
      expect(rejected.stderr).not.toContain(credential);
      expect(existsSync(join(dir, 'control', 'join.json'))).toBe(false);
    }
    const joined = await command(dir, 'control', 'join', '--url', peer.url.href, '--machine', 'fixture-node', '--token-file', tokenFile);
    expect(joined.code).toBe(0);
    expect(joined.stdout).toBe(`Joined ${peer.url.origin} as fixture-node\n`);
    expect(joined.stdout + joined.stderr).not.toContain(credential);
    expect(JSON.parse(readFileSync(join(dir, 'control', 'join.json'), 'utf8'))).toEqual({ url: peer.url.href, machine: 'fixture-node', token: credential });
    expect(statSync(join(dir, 'control', 'join.json')).mode & 0o777).toBe(0o600);
    const found = await command(dir, 'resources', 'where', 'remote-demo', '--json');
    expect(found.code).toBe(0);
    expect(JSON.parse(found.stdout).resources).toMatchObject([{ name: 'remote-demo', machine: 'peer' }]);
    const list = await command(dir, 'resources', 'list', '--json');
    expect(list.code).toBe(0);
    expect(JSON.parse(list.stdout).resources).toHaveLength(1);
    expect(existsSync(join(dir, 'control', 'tokens.json'))).toBe(false);
    expect(found.stdout + found.stderr + list.stdout + list.stderr).not.toContain(credential);
  } finally { peer.stop(true); }
}, 20_000);

test('explicit Primary URL does not send a joined token to another address', async () => {
  const dir = root();
  const joinedPeer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ resources: [] }) });
  const requests: Array<string | null> = [];
  const targetPeer = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req) {
      requests.push(req.headers.get('authorization'));
      return Response.json({ resources: [] });
    },
  });
  try {
    const credential = join(dir, 'credential');
    writeFileSync(credential, 'c'.repeat(64));
    expect((await command(dir, 'control', 'join', '--url', joinedPeer.url.href, '--machine', 'fixture-node', '--token-file', credential)).code).toBe(0);
    const denied = await command(dir, 'resources', 'list', '--primary-url', targetPeer.url.href, '--json');
    expect(denied.code).toBe(2);
    expect(denied.stderr).toContain('관제부 query 토큰 없음');
    expect(denied.stdout).toBe('');
    expect(requests).toEqual([]);
    expect(existsSync(join(dir, 'control', 'tokens.json'))).toBe(false);
    const allowed = await command(dir, 'resources', 'list', '--primary-url', targetPeer.url.href, '--query-token', 'd'.repeat(64), '--json');
    expect(allowed.code).toBe(0);
    expect(JSON.parse(allowed.stdout)).toEqual({ resources: [] });
    expect(requests).toEqual([`Bearer ${'d'.repeat(64)}`]);
    expect(allowed.stdout + allowed.stderr).not.toContain('d'.repeat(64));
  } finally { joinedPeer.stop(true); targetPeer.stop(true); }
});

test('real join accepts a member token on stdin', async () => {
  const dir = root();
  const credential = 'f'.repeat(64);
  const peer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    expect(req.url).toBe(`${peer.url.href}v1/resources?machine=fixture-node`);
    expect(req.headers.get('authorization')).toBe(`Bearer ${credential}`);
    return Response.json({ resources: [] });
  } });
  try {
    const child = Bun.spawn(['bun', entry, `--test=${dir}`, 'control', 'join', '--url', peer.url.href, '--machine', 'fixture-node', '--token-stdin'], {
      cwd, env: { ...process.env, ELANOUS_STATE_DIR: dir, ELANOUS_CONFIG_DIR: dir, ELANOUS_CONTROL_PORT: '', ELANOUS_SUPPRESS_XDG_WARNING: '1' }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
    });
    children.push(child);
    child.stdin.write(`${credential}\n`);
    child.stdin.end();
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code).toBe(0);
    expect(stdout).toBe(`Joined ${peer.url.origin} as fixture-node\n`);
    expect(stdout + stderr).not.toContain(credential);
    expect(JSON.parse(readFileSync(join(dir, 'control', 'join.json'), 'utf8'))).toEqual({ url: peer.url.href, machine: 'fixture-node', token: credential });
  } finally { peer.stop(true); }
});

test('real join refuses argv tokens and failed validation writes no file or stack trace', async () => {
  const dir = root();
  const credential = 'e'.repeat(64);
  const tokenFile = join(dir, 'credential');
  writeFileSync(tokenFile, credential);
  const peer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(credential, { status: 401, statusText: credential }) });
  try {
    const failed = await command(dir, 'control', 'join', '--url', peer.url.href, '--machine', 'fixture-node', '--token-file', tokenFile);
    expect(failed.code).toBe(1);
    expect(failed.stdout).toBe('');
    expect(failed.stderr).toMatch(/^합류 실패: [^\n]+\n$/);
    expect(failed.stderr).not.toMatch(/at |Bun v/);
    expect(failed.stderr).not.toContain(credential);
    expect(existsSync(join(dir, 'control', 'join.json'))).toBe(false);
  } finally { peer.stop(true); }
});

test('a peer cannot reflect the query token through resource output', async () => {
  const dir = root();
  const query = ensureControlTokens(dir).query;
  const resource = { id: 'i1', kind: 'instance', machine: 'local', name: query, endpoint: query, ageMs: 0, expired: false };
  const peer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ resources: [resource] }) });
  try {
    for (const args of [['resources', 'list', '--json'], ['resources', 'list']]) {
      const result = await command(dir, ...args, '--port', String(peer.port));
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('[redacted]');
      expect(result.stdout + result.stderr).not.toContain(query);
    }
  } finally { peer.stop(true); }
}, 15_000);

test('an HTTP failure cannot echo a query token supplied in the peer status text', async () => {
  const dir = root();
  const query = ensureControlTokens(dir).query;
  const peer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null, { status: 503, statusText: query }) });
  try {
    const result = await command(dir, 'resources', 'list', '--port', String(peer.port), '--json');
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('HTTP 503');
    expect(result.stdout + result.stderr).not.toContain(query);
    expect(result.stdout).toBe('');
  } finally { peer.stop(true); }
});

test('unreachable listener emits address and reason, not empty resources; explicit port overrides environment', async () => {
  const dir = root();
  const unused = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('reserved') });
  const port = String(unused.port);
  unused.stop(true);
  const failed = await command(dir, 'resources', 'list', '--port', port, '--json');
  expect(failed.code).toBe(2);
  expect(failed.stderr).toContain(`관제부에 닿지 못함(http://127.0.0.1:${port}/v1/resources · `);
  expect(failed.stderr).toMatch(/관제부에 닿지 못함\(http:\/\/127\.0\.0\.1:\d+\/v1\/resources · .+\)/);
  expect(failed.stdout).toBe('');
  expect(failed.stderr).not.toContain('resources":[]');
  const { port: livePort } = await serve(dir);
  const envCommand = Bun.spawn(['bun', entry, `--test=${dir}`, 'resources', 'list', '--json'], {
    cwd, env: { ...process.env, ELANOUS_STATE_DIR: dir, ELANOUS_CONFIG_DIR: dir, ELANOUS_CONTROL_PORT: livePort }, stdout: 'pipe', stderr: 'pipe',
  });
  children.push(envCommand);
  const [envCode, envOut] = await Promise.all([envCommand.exited, new Response(envCommand.stdout).text()]);
  expect(envCode).toBe(0);
  expect(JSON.parse(envOut)).toEqual({ resources: [] });
  const explicitCommand = Bun.spawn(['bun', entry, `--test=${dir}`, 'resources', 'list', '--port', livePort, '--json'], {
    cwd, env: { ...process.env, ELANOUS_STATE_DIR: dir, ELANOUS_CONFIG_DIR: dir, ELANOUS_CONTROL_PORT: port }, stdout: 'pipe', stderr: 'pipe',
  });
  children.push(explicitCommand);
  const [explicitCode, explicitOut] = await Promise.all([explicitCommand.exited, new Response(explicitCommand.stdout).text()]);
  expect(explicitCode).toBe(0);
  expect(JSON.parse(explicitOut)).toEqual({ resources: [] });
});
