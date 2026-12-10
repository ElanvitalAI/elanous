// BROWSER-WORKER-ASIDE-EGO · BROWSER-WORKER-CLOUD-ADAPTER — the Elanous browser worker end to end over fake browsers and a
// real loopback cloud-provider server: 1-machine route (desktop → ego lite → Aside), session facts, run record, friction
// ledger, fault scenes (read/screenshot/record failure · delay · timeout) and the overflow slot (metering · cap · card).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { BrowserDriverError, createCloudHttpDriver, type BrowserDriver, type BrowserProbe, type BrowserVisitRequest } from './browser-drivers.js';
import {
  createBrowserLedger,
  parseBrowserInjection,
  parseBrowserWorkerPolicy,
  runBrowserTask,
  summarizeFriction,
  type BrowserWorkerPolicy,
} from './browser-providers.js';
import { WorkerRegistryStore } from './store.js';

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world(policyOverride: Partial<BrowserWorkerPolicy> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'bw-'));
  dirs.push(root);
  const store = new WorkerRegistryStore(join(root, 'worker-registry.sqlite'));
  const ledger = createBrowserLedger(join(root, 'browser-workers'));
  const policy = { ...parseBrowserWorkerPolicy(), ...policyOverride };
  return { root, store, ledger, policy };
}

function fakeDriver(provider: string, opts: { probe?: BrowserProbe; isolation?: 'machine' | 'human' | 'remote'; fail?: BrowserDriverError[] } = {}) {
  const calls: BrowserVisitRequest[] = [];
  const fails = [...(opts.fail ?? [])];
  const driver: BrowserDriver = {
    provider,
    isolation: opts.isolation ?? 'machine',
    probe: async () => opts.probe ?? { ok: true },
    async visit(req) {
      calls.push(req);
      const f = fails.shift();
      if (f) throw f;
      mkdirSync(dirname(req.screenshotPath), { recursive: true });
      writeFileSync(req.screenshotPath, Buffer.from(PNG_1PX, 'base64'));
      return {
        url: req.url,
        title: 'Fixture page',
        text: 'Hello from the fixture page',
        screenshotPath: req.screenshotPath,
        session: { provider, isolation: opts.isolation ?? 'machine', profile: null, ownership: 'agent', foreignTabs: 0 },
      };
    },
  };
  return { driver, calls };
}

describe('browser-workers policy', () => {
  test('declares the 1-machine order, 5 tiers, vm isolated-screen provider, and cloud overflow slot', () => {
    const p = parseBrowserWorkerPolicy();
    expect(p.localOrder).toEqual(['desktop', 'ego-lite', 'aside']);
    expect(p.tiers).toEqual({ 1: 'firecrawl', 2: 'local', 3: 'aside', 4: 'vm', 5: 'cloud' });
    expect(p.providers.aside!.session).toBe('human');
    expect(p.providers['ego-lite']!.session).toBe('machine');
    expect(p.providers.vm).toMatchObject({
      id: 'vm',
      tier: 4,
      runtime: 'local',
      session: 'remote',
      capabilities: ['isolated-screen'],
    });
    expect(p.providers.cloud!.runtime).toBe('cloud');
    expect(p.localOrder).not.toContain('cloud');
    expect(p.overflowReasons).toContain('local-unavailable');
  });
  test('a malformed policy throws with the path', () => {
    expect(() => parseBrowserWorkerPolicy({ providers: { x: { driver: 'nope', runtime: 'local', session: 'machine' } } })).toThrow('providers.x.driver');
    expect(() => parseBrowserWorkerPolicy({ local_order: ['ghost'], providers: {} })).toThrow('unknown provider ghost');
    expect(() => parseBrowserWorkerPolicy({ providers: { x: { driver: 'ego-browser', runtime: 'local', session: 'machine', tier: 0 } } })).toThrow('providers.x.tier');
    expect(() => parseBrowserWorkerPolicy({ providers: { x: { driver: 'ego-browser', runtime: 'local', session: 'machine', capabilities: 'isolated-screen' } } })).toThrow('providers.x.capabilities');
  });
  test('injection parsing refuses unknown faults', () => {
    expect(parseBrowserInjection('fail-read!,delay=50,fail-record')).toEqual({ failRead: 'every', delayMs: 50, failRecord: true });
    expect(() => parseBrowserInjection('explode')).toThrow('unknown injection');
  });
});

describe('1-machine scene', () => {
  test('desktop app closed + Aside without a profile → ego lite takes it; registry row, run record, screenshot, session facts, friction', async () => {
    const w = world();
    const desktop = fakeDriver('desktop', { probe: { ok: false, code: 'unavailable', reason: 'the Elanous desktop app (browser bridge) is not running' } });
    const ego = fakeDriver('ego-lite');
    const aside = fakeDriver('aside', { isolation: 'human', probe: { ok: false, code: 'refused', reason: 'Aside needs an explicitly chosen browser profile' } });
    const rec = await runBrowserTask({
      store: w.store, ledger: w.ledger, policy: w.policy, url: 'http://127.0.0.1:1/fixture', command: 'elanous work browser run http://127.0.0.1:1/fixture',
      drivers: { desktop: desktop.driver, 'ego-lite': ego.driver, aside: aside.driver, cloud: fakeDriver('cloud', { probe: { ok: false, code: 'unavailable', reason: 'none' } }).driver },
      runId: 'scene1',
    });
    expect(rec.ok).toBe(true);
    expect(rec.provider).toBe('ego-lite');
    expect(rec.title).toBe('Fixture page');
    expect(rec.session).toEqual({ provider: 'ego-lite', isolation: 'machine', profile: null, ownership: 'agent', foreignTabs: 0 });
    expect(rec.screenshotBytes).toBe(Buffer.from(PNG_1PX, 'base64').length);
    expect(existsSync(rec.screenshotPath!)).toBe(true);
    expect(rec.friction.map((f) => `${f.provider}:${f.kind}`)).toEqual(['desktop:unavailable', 'aside:refused']);
    expect(aside.calls.length).toBe(0); // the person's browser is never driven without a chosen profile

    const row = w.store.getWorker('browser-scene1')!;
    expect(row.kind).toBe('browser');
    expect(row.actualState).toBe('done');
    const runs = w.ledger.readRuns();
    expect(runs.length).toBe(1);
    expect(runs[0]!.command).toContain('work browser run');
    expect(w.ledger.readFriction().length).toBe(2);
  });

  test('read failure on the first visit is retried on the same browser and recorded as recovered', async () => {
    const w = world();
    const ego = fakeDriver('ego-lite');
    const rec = await runBrowserTask({
      store: w.store, ledger: w.ledger, policy: { ...w.policy, localOrder: ['ego-lite'] }, url: 'https://example.test/', command: 'x',
      drivers: { 'ego-lite': ego.driver }, injection: parseBrowserInjection('fail-read'), runId: 'r2',
    });
    expect(rec.ok).toBe(true);
    expect(rec.attempts.map((a) => a.ok)).toEqual([false, true]);
    const f = w.ledger.readFriction();
    expect(f.length).toBe(1);
    expect(f[0]!.code).toBe('read-failed');
    expect(f[0]!.recovered).toBe(true);
    expect(f[0]!.detail).toContain('recovered by ego-lite');
  });

  test('screenshot failure on every visit → failed run, card, friction not recovered; falls through to the next browser first', async () => {
    const w = world();
    const desktop = fakeDriver('desktop');
    const ego = fakeDriver('ego-lite');
    const rec = await runBrowserTask({
      store: w.store, ledger: w.ledger, policy: { ...w.policy, localOrder: ['desktop', 'ego-lite'] }, url: 'https://example.test/', command: 'x',
      drivers: { desktop: desktop.driver, 'ego-lite': ego.driver }, injection: parseBrowserInjection('fail-screenshot!'), runId: 'r3',
    });
    expect(rec.ok).toBe(false);
    expect(rec.attempts.map((a) => `${a.provider}:${a.code}`)).toEqual(['desktop:screenshot-failed', 'desktop:screenshot-failed', 'ego-lite:screenshot-failed', 'ego-lite:screenshot-failed']);
    expect(rec.card?.reason).toBe('task-failed');
    expect(w.ledger.readFriction().every((f) => !f.recovered)).toBe(true);
    expect(w.store.getWorker('browser-r3')!.actualState).toBe('failed');
  });

  test('delay: slow visit is written as «slow»; a delay past the limit is a timeout', async () => {
    const w = world({ slowMs: 20, visitMs: 200 });
    const slow = await runBrowserTask({
      store: w.store, ledger: w.ledger, policy: { ...w.policy, localOrder: ['ego-lite'] }, url: 'https://example.test/', command: 'x',
      drivers: { 'ego-lite': fakeDriver('ego-lite').driver }, injection: parseBrowserInjection('delay=60'), runId: 'r4',
    });
    expect(slow.ok).toBe(true);
    expect(slow.friction.map((f) => f.kind)).toEqual(['slow']);

    const late = await runBrowserTask({
      store: w.store, ledger: w.ledger, policy: { ...w.policy, localOrder: ['ego-lite'], visitMs: 30 }, url: 'https://example.test/', command: 'x',
      drivers: { 'ego-lite': fakeDriver('ego-lite').driver }, injection: parseBrowserInjection('delay=40'), runId: 'r5',
    });
    expect(late.ok).toBe(false);
    expect(late.friction.map((f) => `${f.kind}:${f.recovered}`)).toEqual(['timeout:false', 'timeout:false']);
  });

  test('run record write failure is retried and recorded', async () => {
    const w = world();
    const rec = await runBrowserTask({
      store: w.store, ledger: w.ledger, policy: { ...w.policy, localOrder: ['ego-lite'] }, url: 'https://example.test/', command: 'x',
      drivers: { 'ego-lite': fakeDriver('ego-lite').driver }, injection: parseBrowserInjection('fail-record'), runId: 'r6',
    });
    expect(rec.ok).toBe(true);
    const runs = w.ledger.readRuns();
    expect(runs.length).toBe(1);
    expect(runs[0]!.friction.some((f) => f.kind === 'record-write-failed' && f.recovered)).toBe(true);
    expect(w.ledger.readFriction().map((f) => f.kind)).toEqual(['record-write-failed']);
  });
});

test('vm browser worker returns page text, screenshot, and live watch frame through the worker contract', async () => {
  const w = world();
  const previewPath = join(w.root, 'watch.png');
  const frames: Buffer[] = [];
  let polls = 0;
  const vm = createCloudHttpDriver({
    provider: 'vm', endpoint: 'http://vm.test', token: null, pollMs: 0,
    sleep: async () => {},
    fetchImpl: async (url) => {
      if (url.endsWith('/v1/tasks')) return Response.json({ id: 'vm1' });
      polls += 1;
      if (polls === 1) return Response.json({ status: 'running', frameB64: Buffer.from('live vm frame').toString('base64') });
      return Response.json({ status: 'done', result: { url: 'https://example.test/', title: 'VM page', text: 'VM page text', screenshotB64: PNG_1PX } });
    },
  });
  const rec = await runBrowserTask({
    store: w.store, ledger: w.ledger, policy: w.policy, url: 'https://example.test/', command: 'browser vm',
    drivers: { vm }, provider: 'vm', runId: 'vm-watch',
    preview: { path: previewPath, ready: () => frames.push(readFileSync(previewPath)) },
  });
  expect(rec.ok).toBe(true);
  expect(rec.provider).toBe('vm');
  expect(rec.workerState).toBe('done');
  expect(rec.textHead).toBe('VM page text');
  expect(readFileSync(rec.screenshotPath!)).toEqual(Buffer.from(PNG_1PX, 'base64'));
  expect(frames.length).toBeGreaterThanOrEqual(1);
  expect(frames[0]).toEqual(Buffer.from('live vm frame'));
  expect(frames.at(-1)).toEqual(Buffer.from(PNG_1PX, 'base64'));
  expect(w.ledger.readRuns()[0]?.textHead).toBe('VM page text');
});

describe('cloud overflow slot', () => {
  function fakeProvider() {
    const seen: Array<{ method: string; path: string; auth: string | null }> = [];
    let polls = 0;
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (req) => {
        const u = new URL(req.url);
        seen.push({ method: req.method, path: u.pathname, auth: req.headers.get('authorization') });
        if (req.method === 'POST' && u.pathname === '/v1/tasks') return Response.json({ id: 't1' });
        if (req.method === 'GET' && u.pathname === '/v1/tasks/t1') {
          polls += 1;
          if (polls < 2) return Response.json({ status: 'running' });
          return Response.json({ status: 'done', minutes: 2, result: { url: 'https://example.test/', title: 'Cloud fixture', text: 'cloud text', screenshotB64: PNG_1PX } });
        }
        return new Response('nope', { status: 404 });
      },
    });
    return { server, seen, endpoint: `http://127.0.0.1:${server.port}` };
  }

  test('nothing local → overflow to the cloud provider, result collected, minutes metered; cap reached → stop + card', async () => {
    const w = world({ dailyMinutesCap: 3, minBilledMinutes: 1, cloudPollMs: 5 }); // 출처: #42719 scene fixture — 2 metered + 1 minimum fits exactly, the next stops
    const p = fakeProvider();
    try {
      const cloud = createCloudHttpDriver({ provider: 'cloud', endpoint: p.endpoint, token: 'tok', pollMs: 5 });
      const drivers = { desktop: fakeDriver('desktop').driver, 'ego-lite': fakeDriver('ego-lite').driver, aside: fakeDriver('aside').driver, cloud };
      const rec = await runBrowserTask({
        store: w.store, ledger: w.ledger, policy: w.policy, url: 'https://example.test/', command: 'x', drivers,
        injection: parseBrowserInjection('local-unavailable'), runId: 'c1',
      });
      expect(rec.ok).toBe(true);
      expect(rec.provider).toBe('cloud');
      expect(rec.overflow).toBe('local-unavailable');
      expect(rec.title).toBe('Cloud fixture');
      expect(rec.session?.isolation).toBe('remote');
      expect(p.seen[0]).toEqual({ method: 'POST', path: '/v1/tasks', auth: 'Bearer tok' });
      const day = new Date().toISOString().slice(0, 10);
      expect(w.ledger.cloudMinutes(day)).toBe(2);
      expect(rec.friction.map((f) => f.kind)).toEqual(['unavailable', 'unavailable', 'unavailable', 'overflow']);

      // 2 used + 1 minimum = 3 ≤ 3 → one more allowed; then 4 used → the next stops.
      const explicit = await runBrowserTask({ store: w.store, ledger: w.ledger, policy: w.policy, url: 'https://example.test/', command: 'x', drivers, provider: 'cloud', overflowReason: 'machine-asleep', runId: 'c2' });
      expect(explicit.provider).toBe('cloud');
      expect(explicit.overflow).toBe('machine-asleep');
      const capped = await runBrowserTask({ store: w.store, ledger: w.ledger, policy: w.policy, url: 'https://example.test/', command: 'x', drivers, overflowReason: 'machine-asleep', runId: 'c3' });
      expect(capped.ok).toBe(false);
      expect(capped.card?.reason).toBe('cap-reached');
      expect(capped.workerId).toBeNull();
      expect(w.ledger.readFriction().some((f) => f.kind === 'cap-reached' && f.runId === 'c3')).toBe(true);
    } finally {
      p.server.stop(true);
    }
  });

  test('ELAN-ASK-FIRST-RULES: explicitly requesting cloud still requires an overflow reason and budget', async () => {
    const w = world({ dailyMinutesCap: 0 });
    const cloud = fakeDriver('cloud', { isolation: 'remote' });
    const request = {
      store: w.store, ledger: w.ledger, policy: w.policy, url: 'https://example.test/',
      command: 'browser test', drivers: { cloud: cloud.driver }, provider: 'cloud',
    };
    const direct = await runBrowserTask({ ...request, runId: 'direct-cloud' });
    expect(direct.card?.reason).toBe('overflow-reason-required');
    const invalid = await runBrowserTask({ ...request, runId: 'invalid-cloud', overflowReason: 'because' });
    expect(invalid.card?.reason).toBe('overflow-reason-not-allowed');
    const capped = await runBrowserTask({ ...request, runId: 'capped-cloud', overflowReason: 'machine-asleep' });
    expect(capped.card?.reason).toBe('cap-reached');
    expect(cloud.calls).toEqual([]);
    expect(w.store.listWorkers()).toEqual([]);
  });

  test('nothing local and no provider connected → card, no worker row; a reason outside the policy is refused', async () => {
    const w = world();
    const drivers = {
      'ego-lite': fakeDriver('ego-lite').driver,
      cloud: createCloudHttpDriver({ provider: 'cloud', endpoint: null, token: null, pollMs: 5 }),
    };
    const rec = await runBrowserTask({ store: w.store, ledger: w.ledger, policy: { ...w.policy, localOrder: ['ego-lite'] }, url: 'https://example.test/', command: 'x', drivers, injection: parseBrowserInjection('local-unavailable'), runId: 'n1' });
    expect(rec.card?.reason).toBe('no-overflow-provider');
    expect(w.store.listWorkers().length).toBe(0);
    const bad = await runBrowserTask({ store: w.store, ledger: w.ledger, policy: w.policy, url: 'https://example.test/', command: 'x', drivers, overflowReason: 'because', runId: 'n2' });
    expect(bad.card?.reason).toBe('overflow-reason-not-allowed');
    expect(readFileSync(join(w.ledger.dir, 'runs.jsonl'), 'utf8').trim().split('\n').length).toBe(2);
  });
});

test('summarizeFriction groups the co-evolution feed by browser and kind', () => {
  const rows = [
    { at: '2026-12-04T01:00:00Z', runId: 'a', provider: 'ego-lite', kind: 'slow' as const, detail: 'd1', recovered: true },
    { at: '2026-12-04T02:00:00Z', runId: 'b', provider: 'ego-lite', kind: 'slow' as const, detail: 'd2', recovered: true },
    { at: '2026-12-04T01:30:00Z', runId: 'c', provider: 'aside', kind: 'refused' as const, detail: 'd3', recovered: false },
  ];
  expect(summarizeFriction(rows)).toEqual([
    { provider: 'ego-lite', kind: 'slow', count: 2, recovered: 2, last: '2026-12-04T02:00:00Z', lastDetail: 'd2' },
    { provider: 'aside', kind: 'refused', count: 1, recovered: 0, last: '2026-12-04T01:30:00Z', lastDetail: 'd3' },
  ]);
});
