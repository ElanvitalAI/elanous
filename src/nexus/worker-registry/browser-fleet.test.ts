import { test, expect, afterEach } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseBrowserFleetPolicy, runBrowserFleet } from './browser-fleet.js';
import { createBrowserLedger, parseBrowserWorkerPolicy } from './browser-providers.js';
import type { AsideBrowserTaskRunner } from './browser-worker.js';
import type { BrowserDriver } from './browser-drivers.js';
import { readFileSync } from 'node:fs';
import { scanTsWaitLinesWithoutReason } from '../../../scripts/ratchets/wait-lines-reason.js';
import { WorkerRegistryStore } from './store.js';

const fleetPolicy = parseBrowserFleetPolicy();
const policy = parseBrowserWorkerPolicy();
const cloud = Object.values(policy.providers).find(provider => provider.runtime === 'cloud')!.id;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const pngHash = createHash('sha256').update(png).digest('hex');
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function scene(fail?: (host: string, url: string) => boolean, screenshot = png, sha256: string | null = pngHash) {
  const root = mkdtempSync(join(tmpdir(), 'browser-fleet-'));
  const store = new WorkerRegistryStore(join(root, 'workers.sqlite'));
  const ledger = createBrowserLedger(join(root, 'ledger'));
  cleanups.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });

  const started = new Map<string, { host: string; url: string }>();
  const active = new Map<string, number>();
  const peaks = new Map<string, number>();
  const remoteRunner: AsideBrowserTaskRunner = {
    async spawn({ host, url, id }) {
      started.set(id, { host: host!, url: url! });
      const count = (active.get(host!) ?? 0) + 1;
      active.set(host!, count);
      peaks.set(host!, Math.max(count, peaks.get(host!) ?? 0));
    },
    async observe() { return { state: 'working' }; },
    async collect(id) {
      const { host, url } = started.get(id)!;
      active.set(host, active.get(host)! - 1);
      if (fail?.(host, url)) return { ok: false, summary: 'Worker lost its browser.' };
      const path = join(root, `${id}.png`);
      writeFileSync(path, screenshot);
      return { ok: true, summary: `Read ${url}`, artifacts: [sha256 === null ? { path } : { path, sha256 }] };
    },
    async send() { return { ok: false }; },
    async steer() {},
    stop() {},
  };
  let cloudVisits = 0;
  const cloudDriver: BrowserDriver = {
    provider: cloud, isolation: 'remote',
    async probe() { return { ok: true }; },
    async visit({ screenshotPath, url }) {
      cloudVisits += 1;
      const path = join(root, screenshotPath.split('/').at(-1)!);
      writeFileSync(path, png);
      return { url, title: url, text: 'Cloud result', screenshotPath: path, session: { provider: cloud, isolation: 'remote', profile: null, ownership: null, foreignTabs: null } };
    },
  };
  return {
    store, started, peaks, ledger, cloudVisits: () => cloudVisits,
    opts: {
      store, ledger, remoteRunner, hosts: ['synthetic-a', 'synthetic-b'],
      drivers: { [cloud]: cloudDriver },
      localMemoryMb: () => fleetPolicy.localMemoryBudgetMb,
      visits: Array.from({ length: 10 }, (_, i) => ({ url: `https://example.test/visit/${i}` })),
    },
  };
}

test('ten browser visits use both registry hosts and collect every screenshot without local allocations', async () => {
  const s = scene();
  const result = await runBrowserFleet(s.opts);
  expect(result.ok).toBe(true);
  expect(result.visits).toHaveLength(10);
  expect(new Set(result.visits.map(visit => visit.host))).toEqual(new Set(s.opts.hosts));
  expect(result.visits.every(visit => visit.ok && visit.screenshotPath && visit.summary === `Read ${visit.url}`)).toBe(true);
  for (const visit of result.visits) {
    expect(s.store.getWorker(visit.workerId!)).toMatchObject({ kind: 'browser', host: visit.host, actualState: 'done' });
  }
  expect(Math.max(...s.peaks.values())).toBeLessThanOrEqual(fleetPolicy.remoteSlotsPerHost);
  expect(result.localMemoryAfterMb).toBe(result.localMemoryBeforeMb);
  expect(result.localMemoryAfterMb).toBeLessThanOrEqual(fleetPolicy.localMemoryBudgetMb);
  expect(s.cloudVisits()).toBe(0);
});

test('autopsy records the worker failure before another host collects the visit', async () => {
  const s = scene(host => host === 'synthetic-a');
  const result = await runBrowserFleet(s.opts);
  expect(result.ok).toBe(true);
  expect(result.autopsies.length).toBeGreaterThan(0);
  for (const attempt of result.autopsies) {
    expect(attempt).toMatchObject({ host: 'synthetic-a', reason: 'Worker lost its browser.' });
    expect(s.store.getWorker(attempt.workerId!)?.actualState).toBe('failed');
    expect(result.visits.find(visit => visit.url === attempt.url)).toMatchObject({ host: 'synthetic-b', ok: true });
  }
  expect(s.cloudVisits()).toBe(0);
});

test('only an allowed overflow reason can dispatch the cloud and the daily meter still applies', async () => {
  const s = scene();
  const opts = { ...s.opts, hosts: [], visits: s.opts.visits.slice(0, 1) };
  expect((await runBrowserFleet(opts)).ok).toBe(false);
  expect((await runBrowserFleet({ ...opts, overflowReason: 'worker-died' })).ok).toBe(false);
  expect(s.cloudVisits()).toBe(0);
  const overflowReason = 'parallel-over-local';
  const result = await runBrowserFleet({ ...opts, overflowReason });
  expect(result.ok).toBe(true);
  expect(result.visits[0]).toMatchObject({ overflow: overflowReason, ok: true });
  const day = new Date().toISOString().slice(0, 10);
  s.ledger.addCloudMinutes(day, policy.dailyMinutesCap);
  expect((await runBrowserFleet({ ...opts, overflowReason })).ok).toBe(false);
  expect(s.cloudVisits()).toBe(1);
});

test('a non-PNG screenshot is rejected even when its reported digest matches', async () => {
  const corrupt = Buffer.from('synthetic screenshot');
  const s = scene(undefined, corrupt, createHash('sha256').update(corrupt).digest('hex'));
  const result = await runBrowserFleet({ ...s.opts, visits: s.opts.visits.slice(0, 1) });
  expect(result.ok).toBe(false);
  expect(result.visits[0]).toMatchObject({ ok: false, screenshotPath: null });
  expect(result.autopsies.map(attempt => attempt.host)).toEqual(s.opts.hosts);
});

test('a PNG with bytes changed after hashing is rejected', async () => {
  const corrupt = Buffer.from(png);
  corrupt[corrupt.length - 1]! ^= 1;
  const s = scene(undefined, corrupt);
  const result = await runBrowserFleet({ ...s.opts, visits: s.opts.visits.slice(0, 1) });
  expect(result.ok).toBe(false);
  expect(result.visits[0]).toMatchObject({ ok: false, screenshotPath: null });
});

test('a PNG without a reported digest is accepted', async () => {
  const s = scene(undefined, png, null);
  const result = await runBrowserFleet({ ...s.opts, visits: s.opts.visits.slice(0, 1) });
  expect(result.ok).toBe(true);
  expect(result.visits[0]?.screenshotPath).toBeTruthy();
});

function localDriverForVisit(beforeScreenshot: () => Promise<void> = async () => {}) {
  const local = policy.localOrder[0]!;
  const localDriver: BrowserDriver = {
    provider: local,
    isolation: 'machine',
    async probe() { return { ok: true }; },
    async visit({ screenshotPath, url }) {
      await beforeScreenshot();
      mkdirSync(dirname(screenshotPath), { recursive: true });
      writeFileSync(screenshotPath, png);
      return { url, title: url, text: 'Local result', screenshotPath,
        session: { provider: local, isolation: 'machine', profile: null, ownership: null, foreignTabs: null } };
    },
  };
  return { [local]: localDriver };
}

test('only the budgeted visit starts locally and the rest go to registry hosts', async () => {
  const s = scene();
  const result = await runBrowserFleet({
    ...s.opts, drivers: { ...s.opts.drivers, ...localDriverForVisit() },
    localMemoryMb: () => fleetPolicy.localMemoryBudgetMb - fleetPolicy.localVisitMemoryMb,
  });
  expect(result.ok).toBe(true);
  expect(result.visits[0]).toMatchObject({ host: null, summary: 'Local result' });
  expect(s.started.size).toBe(9);
  expect(s.cloudVisits()).toBe(0);
});

test('concurrent fleets share the budget and release it when a local visit ends', async () => {
  const s = scene();
  const localStarted = Promise.withResolvers<void>();
  const finishLocal = Promise.withResolvers<void>();
  const opts = {
    ...s.opts, visits: s.opts.visits.slice(0, 1),
    localMemoryMb: () => fleetPolicy.localMemoryBudgetMb - fleetPolicy.localVisitMemoryMb,
  };
  const first = runBrowserFleet({
    ...opts, runId: 'first',
    drivers: localDriverForVisit(async () => {
      localStarted.resolve();
      await finishLocal.promise;
    }),
  });
  try {
    await Promise.race([localStarted.promise, first.then(() => { throw Error('The first fleet never started locally'); })]);
    const second = await runBrowserFleet({ ...opts, runId: 'second', drivers: localDriverForVisit() });
    expect(second.ok).toBe(true);
    expect(second.visits[0]?.host).toBe(s.opts.hosts[0]!);
  } finally {
    finishLocal.resolve();
    await first;
  }
  expect((await first).visits[0]).toMatchObject({ host: null, ok: true });
  const next = await runBrowserFleet({ ...opts, runId: 'next', drivers: localDriverForVisit() });
  expect(next.visits[0]).toMatchObject({ host: null, ok: true });
});

test('the actual remote and local timeout waits retain their reasons', () => {
  for (const [name, reason, wait] of [
    ['browser-fleet.ts', '// Bound a hung remote attempt so its queue slot can be released.', 'timer = setTimeout('],
    ['browser-providers.ts', '// Bound a hung driver visit and abort it before releasing the local budget.', 'visitTimer = setTimeout('],
  ]) {
    const file = `src/nexus/worker-registry/${name}`;
    const source = readFileSync(new URL(name!, import.meta.url), 'utf8');
    const line = source.split('\n').findIndex(row => row.includes(wait!)) + 1;
    expect(line).toBeGreaterThan(0);
    expect(source).toContain(reason!);
    expect(scanTsWaitLinesWithoutReason(source, file).some(row => row.line === line)).toBe(false);
    expect(scanTsWaitLinesWithoutReason(source.replace(reason!, ''), file).some(row => row.line === line)).toBe(true);
  }
});

test('the real wait-line gate rejects either timeout if its reason is removed', async () => {
  const { findWaitLinesWithoutReason } = await import('../../../scripts/ratchets/wait-lines-reason.js');
  for (const [name, reason] of [
    ['browser-fleet.ts', '// Bound a hung remote attempt so its queue slot can be released.'],
    ['browser-providers.ts', '// Bound a hung driver visit and abort it before releasing the local budget.'],
  ]) {
    const path = `src/nexus/worker-registry/${name}`;
    const source = readFileSync(new URL(name!, import.meta.url), 'utf8');
    const diff = (text: string) => {
      const lines = text.split('\n');
      return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => `+${line}`).join('\n')}\n`;
    };
    const baseline = findWaitLinesWithoutReason(diff(source));
    const mutated = findWaitLinesWithoutReason(diff(source.replace(reason!, '')));
    expect(mutated.length).toBe(baseline.length + 1);
  }
});

test('the actual merge-base wait gate accepts the browser timeout reasons', async () => {
  const { runWaitLinesReasonGate } = await import('../../../scripts/ratchets/wait-lines-reason.js');
  const logs: string[] = [];
  expect(runWaitLinesReasonGate({ log: message => logs.push(message) })).toBe(0);
  expect(logs.join('\n')).toContain('no new wait line without reason');
});

test('a hung remote job terminates at actorTimeoutMs with its reason and the next queued job runs', async () => {
  const s = scene();
  const stopped: Array<{ id: string; reason?: string }> = [];
  const hungRunner: AsideBrowserTaskRunner = {
    ...s.opts.remoteRunner,
    async collect(id) {
      const { url } = s.started.get(id)!;
      if (url.endsWith('/0')) return await new Promise<never>(() => {});
      return await s.opts.remoteRunner.collect(id);
    },
    stop(id, reason) {
      stopped.push({ id, reason });
    },
  };
  const result = await runBrowserFleet({
    ...s.opts,
    hosts: ['synthetic-a'],
    fleetPolicy: { ...fleetPolicy, actorTimeoutMs: 30, remoteSlotsPerHost: 1 },
    remoteRunner: hungRunner,
    visits: s.opts.visits.slice(0, 2),
  });
  expect(result.ok).toBe(false);
  expect(result.visits[0]).toMatchObject({ ok: false, screenshotPath: null });
  expect(result.visits[0]!.summary).toContain('timed out after 30 ms');
  expect(stopped.some(entry => entry.id === result.visits[0]!.workerId)).toBe(true);
  expect(result.visits[1]).toMatchObject({ ok: true, host: 'synthetic-a', summary: 'Read https://example.test/visit/1' });
});

test('a hung local job terminates at visitMs with its reason and releases the local budget', async () => {
  const s = scene();
  const local = policy.localOrder[0]!;
  const hungLocal: BrowserDriver = {
    provider: local,
    isolation: 'machine',
    async probe() { return { ok: true }; },
    async visit({ screenshotPath, url }) {
      if (url.endsWith('/0')) return await new Promise<never>(() => {});
      mkdirSync(dirname(screenshotPath), { recursive: true });
      writeFileSync(screenshotPath, png);
      return {
        url, title: url, text: 'Local next', screenshotPath,
        session: { provider: local, isolation: 'machine', profile: null, ownership: null, foreignTabs: null },
      };
    },
  };
  const opts = {
    ...s.opts,
    hosts: [] as string[],
    policy: { ...policy, visitMs: 30, localOrder: [local] },
    drivers: { ...s.opts.drivers, [local]: hungLocal },
    localMemoryMb: () => fleetPolicy.localMemoryBudgetMb - fleetPolicy.localVisitMemoryMb,
  };
  const first = await runBrowserFleet({ ...opts, visits: s.opts.visits.slice(0, 1) });
  expect(first.ok).toBe(false);
  expect(first.visits[0]!.summary).toContain('timed out after 30 ms');
  const second = await runBrowserFleet({ ...opts, visits: s.opts.visits.slice(1, 2) });
  expect(second.ok).toBe(true);
  expect(second.visits[0]).toMatchObject({ ok: true, host: null, summary: 'Local next' });
});
