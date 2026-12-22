import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import facts from '../../worlds/browser-fleet-facts.yaml';
import { parseBrowserFleetPolicy, runBrowserFleet } from '../../../nexus/worker-registry/browser-fleet.js';
import { createBrowserLedger, parseBrowserWorkerPolicy } from '../../../nexus/worker-registry/browser-providers.js';
import type { AsideBrowserTaskRunner } from '../../../nexus/worker-registry/browser-worker.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenarioContext } from '../types.js';

export async function verifyHostRecovery(root: string, recorder: SimWorldScenarioContext['recorder']) {
  const store = new WorkerRegistryStore(join(root, 'workers.sqlite'));
  const policy = parseBrowserWorkerPolicy();
  const started = new Map<string, string>();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const runner: AsideBrowserTaskRunner = {
    async spawn({ id, host }) { started.set(id, host!); },
    async observe() { return { state: 'working' }; },
    async collect(id) {
      if (started.get(id) === facts.browser_hosts[0]) return { ok: false, summary: 'Synthetic host unreachable' };
      const path = join(root, `${id}.png`);
      writeFileSync(path, png);
      return { ok: true, summary: 'Portal available', artifacts: [{ path, sha256: createHash('sha256').update(png).digest('hex') }] };
    },
    async send() { return { ok: false }; },
    async steer() {},
    stop() {},
  };
  try {
    const result = await runBrowserFleet({
      store, policy, ledger: createBrowserLedger(join(root, policy.ledgerDir)), drivers: {}, remoteRunner: runner,
      hosts: facts.browser_hosts, visits: [{ url: facts.document_origin }], runId: 'scene-b-host-loss',
      localMemoryMb: () => parseBrowserFleetPolicy().localMemoryBudgetMb,
    });
    assert.equal(result.ok, true);
    assert.equal(result.autopsies.length, 1);
    assert.equal(result.autopsies[0]!.host, facts.browser_hosts[0]);
    assert.equal(result.visits[0]!.host, facts.browser_hosts[1]);
    recorder.event('browser.scene.host-recovered', { failed: result.autopsies[0]!.host, selected: result.visits[0]!.host });
  } finally {
    store.close();
  }
}
