import { expect, test } from 'bun:test';
import { runPwaStart } from './pwa-start.js';
import { networkInterfaces, tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { simWorldScenarios } from '../ux-sim/sim-world/land/goal-post-land-core-61956-proof.js';
import { simWorldScenarios as repairScenarios } from '../ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-62186-PROOF.js';
import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';

test('real CLI restores a local NIC and serves health there', async () => {
  const nic = Object.values(networkInterfaces()).flat().find(x => x?.family === 'IPv4' && !x.internal)?.address;
  expect(nic).toBeDefined();
  if (!nic) throw new Error('real NIC is unavailable; CLI NIC verification is unmeasured');
  const listener = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address();
      if (!address || typeof address === 'string') return reject(new Error('port unavailable'));
      const selected = address.port;
      listener.close(err => err ? reject(err) : resolve(selected));
    });
  });
  const root = mkdtempSync(join(tmpdir(), 'pwa-nic-proof-'));
  const priorBase = process.env.ELANOUS_SIMKIT_PORT_BASE;
  const priorCount = process.env.ELANOUS_SIMKIT_PORT_COUNT;
  const events: Array<{ name: string; data: Record<string, unknown> }> = [];
  try {
    process.env.ELANOUS_SIMKIT_PORT_BASE = String(port);
    process.env.ELANOUS_SIMKIT_PORT_COUNT = '1';
    const scenario = simWorldScenarios[0]!;
    const context = { universeRoot: root, recorder: { event: (name: string, data: Record<string, unknown>) => events.push({ name, data }) } } as unknown as Parameters<typeof scenario.run>[0];
    const result = await scenario.run(context);
    expect(result.ok).toBe(true);
    expect(events).toContainEqual({ name: 'probe-interface', data: { host: nic, actualNic: true } });
    expect(events).toContainEqual({ name: 'nic-health', data: { host: nic, status: 200, exitCode: 0 } });
    expect(events).toContainEqual({ name: 'old-loopback-probe', data: { result: 'ECONNREFUSED' } });
  } finally {
    if (priorBase === undefined) delete process.env.ELANOUS_SIMKIT_PORT_BASE; else process.env.ELANOUS_SIMKIT_PORT_BASE = priorBase;
    if (priorCount === undefined) delete process.env.ELANOUS_SIMKIT_PORT_COUNT; else process.env.ELANOUS_SIMKIT_PORT_COUNT = priorCount;
    rmSync(root, { recursive: true, force: true });
  }
}, 150000);

test('repair scene runs LAN startup through the product entry', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const scenario = repairScenarios[0]!;
  const context = { recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as Parameters<typeof scenario.run>[0];
  expect(await scenario.run(context)).toEqual({ ok: true });
  expect(events).toEqual([{ name: 'lan-health', data: { exitCode: 0, urls: ['http://192.0.2.10:43123/v1/health', 'http://192.0.2.10:43123/v1/health'], unmounts: 0 } }]);
});

test('repair scene is registered and passes in the simulation kernel', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-land-62186-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: join(import.meta.dir, '../ux-sim/worlds'),
      expectFile: join(import.meta.dir, '../ux-sim/worlds/sim-world-expect.json'),
      only: 'GOAL-LAND-REPAIR-62186-PROOF', engine: 'both', seed: 1, expectBaseFile: null, runDir,
    });
    expect(rows.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30000);

test('preflight preserves a healthy LAN listener before starting', async () => {
  const urls: string[] = [];
  let unmounts = 0;
  const result = await runPwaStart({
    httpPort: 43123, httpHost: '192.0.2.10', preflightStaleServe: true,
    out: { log() {}, error() {} }, bgLaunchFn: async () => ({ exitCode: 0 }),
    readShareSwitchFn: () => 'disabled',
    unmountServeFn: async () => { unmounts++; return { ok: true }; },
    fetchFn: (async (url: string | URL | Request) => {
      urls.push(String(url));
      if (String(url) !== 'http://192.0.2.10:43123/v1/health') throw new Error('wrong interface');
      return new Response('', { status: 200 });
    }) as typeof fetch,
  });
  expect(result.exitCode).toBe(0);
  expect(urls).toEqual(['http://192.0.2.10:43123/v1/health']);
  expect(unmounts).toBe(0);
});

test('preflight cleans up when the LAN health read fails', async () => {
  let unmountedPort = 0;
  const result = await runPwaStart({
    httpPort: 43123, httpHost: '192.0.2.10', preflightStaleServe: true,
    out: { log() {}, error() {} }, bgLaunchFn: async () => ({ exitCode: 0 }),
    readShareSwitchFn: () => 'disabled',
    unmountServeFn: async port => { unmountedPort = port; return { ok: true }; },
    fetchFn: (async (): Promise<Response> => { throw new Error('unreachable'); }) as unknown as typeof fetch,
  });
  expect(result.exitCode).toBe(0);
  expect(unmountedPort).toBe(43123);
});

test('static start verifies the resolved NIC address', async () => {
  let time = 0;
  const urls: string[] = [];
  const result = await runPwaStart({
    httpPort: 43123,
    httpHost: '192.0.2.10',
    verifyListen: true,
    out: { log() {}, error() {} },
    bgLaunchFn: async () => ({ exitCode: 0 }),
    readShareSwitchFn: () => 'disabled',
    now: () => time,
    sleepFn: async (ms) => { time += ms; },
    fetchFn: (async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response('', { status: String(url) === 'http://192.0.2.10:43123/v1/health' ? 200 : 503 });
    }) as typeof fetch,
  });
  expect(result.exitCode).toBe(0);
  expect(urls).toContain('http://192.0.2.10:43123/v1/health');
});

test('HMR uses the LAN address for health and proxy registration', async () => {
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  const result = await runPwaStart({
    httpPort: 43123, devPort: 43124, httpHost: '192.0.2.10', mode: 'hmr', autoBuild: false,
    resolveDefaultHttpHostFn: () => '127.0.0.1',
    out: { log() {}, error() {} },
    bgLaunchFn: async () => ({ exitCode: 0 }),
    devLaunchFn: async () => ({ exitCode: 0 }),
    readShareSwitchFn: () => 'disabled',
    fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response('', { status: 200 });
    }) as typeof fetch,
  });
  expect(result.exitCode).toBe(0);
  expect(requests).toEqual([
    { url: 'http://192.0.2.10:43123/v1/health', method: 'GET', body: null },
    { url: 'http://localhost:43124/app/', method: 'GET', body: null },
    { url: 'http://192.0.2.10:43123/v1/nexus/admin/pwa-dev-proxy', method: 'POST', body: { upstream: 'http://localhost:43124' } },
  ]);
});

test('wildcard bind still probes loopback and a failed health check fails startup', async () => {
  let time = 0;
  const urls: string[] = [];
  const result = await runPwaStart({
    httpPort: 43123, httpHost: '0.0.0.0', verifyListen: true,
    out: { log() {}, error() {} }, bgLaunchFn: async () => ({ exitCode: 0 }),
    readShareSwitchFn: () => 'disabled', now: () => time,
    sleepFn: async (ms) => { time += ms; },
    fetchFn: (async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response('', { status: 503 });
    }) as typeof fetch,
  });
  expect(result.exitCode).toBe(1);
  expect(urls[0]).toBe('http://127.0.0.1:43123/v1/health');
  expect(time).toBe(30000);
});
