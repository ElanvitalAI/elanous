import { expect, test } from 'bun:test';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { BrowserPrepareError, BrowserProgenitor, loadBrowserPolicy, plan } from './browser-progenitor.js';

const policy = loadBrowserPolicy();
const hostClass = policy.hosts[0];
const idle = { browser_requests: 0, idleMinutes: policy.idleMinutes };
const capacity = { count: 0, busy: 0, hostClass, hostRoom: policy.max, budgetRoom: policy.max };

test('growth is bounded by lineage, host and budget and refused on excluded hosts', () => {
  const demand = { browser_requests: policy.max + 1, idleMinutes: 0 };
  expect(plan(demand, capacity, policy).grow).toBe(policy.max);
  expect(plan(demand, { ...capacity, hostRoom: 1 }, policy).grow).toBe(1);
  const noRoom = 0;
  expect(plan(demand, { ...capacity, budgetRoom: noRoom }, policy).grow).toBe(0);
  expect(plan(demand, { ...capacity, hostClass: policy.refuseHosts[0] }, policy).grow).toBe(0);
  expect(plan(idle, { ...capacity, count: 2, busy: 1 }, policy)).toEqual({ target: 1, cool: 1, grow: 0 });
});

test('warm publishes readiness only after Chrome reports its extension and version', async () => {
  const root = await mkdtemp(join(tmpdir(), 'browser-probe-test-'));
  const store = new WorkerRegistryStore(':memory:');
  const binary = join(root, 'synthetic-chrome');
  const versionRequested = Promise.withResolvers<void>();
  const version = Promise.withResolvers<Response>();
  const actor = new BrowserProgenitor({
    id: 'test-browser', facts: { hostClass, chrome: { binary, version: '1' } }, policy, store,
    runtime: {
      async fetchDevTools(url) {
        if (url.endsWith('/json/version')) {
          versionRequested.resolve();
          return version.promise;
        }
        return Response.json([{ type: 'service_worker', url: 'chrome-extension://synthetic/service-worker.js' }]);
      },
    },
  });
  try {
    await writeFile(binary, `#!/bin/sh
exec "${process.execPath}" "$0.ts" "$@"
`, { mode: 0o700 });
    await writeFile(binary + '.ts', `const profile = process.argv.find(arg => arg.startsWith('--user-data-dir=')).split('=')[1];
await Bun.write(profile + '/DevToolsActivePort', '12345');
await Bun.sleep(10000);
`);
    const warm = actor.warm();
    await Promise.race([versionRequested.promise, warm]);
    expect(store.getWorker('test-browser')).toBeUndefined();
    version.resolve(Response.json({ Browser: 'Chrome/1.0' }));
    await warm;
    expect(store.getWorker('test-browser')?.actualState).toBe('idle');
    expect(store.eventsSince(0).filter(event => event.type === 'output').map(event => JSON.parse(event.detail!)))
      .toEqual([{ event: 'warming' }, { event: 'ready' }]);
    const claim = await actor.inbox({ type: 'claim', requestId: 'one' });
    expect(claim.version).toBe('1.0');
    await access(claim.profileDir);
    await actor.inbox({ type: 'release', requestId: 'one' });
    await expect(access(claim.profileDir)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    version.resolve(Response.json({ Browser: 'Chrome/1.0' }));
    await actor.release().catch(() => {});
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('missing Chrome rejects warmup and pending claims without a profile or ready worker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'browser-missing-test-'));
  const store = new WorkerRegistryStore(':memory:');
  let createdProfile = false;
  const actor = new BrowserProgenitor({
    id: 'missing-browser',
    facts: { hostClass, chrome: { binary: join(root, 'missing-chrome'), version: '1' } },
    policy,
    store,
    runtime: {
      createProfile() {
        createdProfile = true;
        return mkdtemp(join(root, 'profile-'));
      },
    },
  });
  try {
    const warm = actor.warm();
    const claim = actor.inbox({ type: 'claim', requestId: 'one' });
    for (const outcome of await Promise.allSettled([warm, claim])) {
      expect(outcome.status).toBe('rejected');
      if (outcome.status !== 'rejected') throw new Error('Expected preparation to fail');
      expect(outcome.reason).toBeInstanceOf(BrowserPrepareError);
      expect(outcome.reason.failure.code).toBe('chrome-missing');
    }
    expect(createdProfile).toBe(false);
    expect(store.getWorker('missing-browser')).toBeUndefined();
    expect(store.eventsSince(0).map(event => JSON.parse(event.detail!).event)).toEqual(['warming', 'failed']);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
