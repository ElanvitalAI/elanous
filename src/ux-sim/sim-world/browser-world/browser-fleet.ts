import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import facts from '../../worlds/browser-fleet-facts.yaml';
import type { BrowserDriver } from '../../../nexus/worker-registry/browser-drivers.js';
import { parseBrowserFleetPolicy, runBrowserFleet } from '../../../nexus/worker-registry/browser-fleet.js';
import { readBrowserFleetWatch } from '../../../nexus/worker-registry/browser-fleet-watch.js';
import { createBrowserLedger, parseBrowserWorkerPolicy } from '../../../nexus/worker-registry/browser-providers.js';
import { createRemoteBrowserRunner } from '../../../nexus/worker-registry/browser-fleet-remote.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const screenshotHash = createHash('sha256').update(PNG).digest('hex');
const world = facts as { browser_hosts: string[]; document_origin: string };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-FLEET-RUN',
  title: 'Watch ten visits on two remote browser hosts without starting a local browser',
  async run({ universeRoot, recorder }) {
    const policy = parseBrowserWorkerPolicy();
    const budget = parseBrowserFleetPolicy().localMemoryBudgetMb;
    const ledger = createBrowserLedger(join(universeRoot, policy.ledgerDir));
    const store = new WorkerRegistryStore(join(universeRoot, 'browser-fleet.sqlite'));
    const output = join(universeRoot, 'screenshots');
    mkdirSync(output, { recursive: true });
    const visitedHosts = new Set<string>();
    const frames = new Map<string, string>();
    const results = new Map<string, string>();
    const progress = new Set<string>();
    let deliveredBeforeResult = true;
    const unsubscribe = store.subscribe((event) => {
      const watch = readBrowserFleetWatch(event);
      if (!watch) return;
      switch (watch.event.type) {
        case 'progress': progress.add(watch.workerId); break;
        case 'frame': frames.set(watch.workerId, watch.event.path); break;
        case 'result': results.set(watch.workerId, watch.event.result.summary); break;
      }
      recorder.event(`desktop.browser.${watch.event.type}`, { worker: watch.workerId });
    });
    const cloudRequests: string[] = [];
    let localMemoryMb = budget;
    try {
      const remoteRunner = createRemoteBrowserRunner({
        store,
        connect(host, input) {
          if (!world.browser_hosts.includes(host)) throw new Error('Browser visit used an unknown world host');
          visitedHosts.add(host);
          if (!input.url) throw new Error('Browser visit was missing its URL');
          const name = new URL(input.url).pathname.slice(1);
          const corrupt = input.fanout === 'corrupt-frame' && host === world.browser_hosts[0];
          const path = join(output, corrupt ? `${name}-corrupt.png` : `${name}.png`);
          async function* events() {
            yield { type: 'progress', observation: { state: 'working', url: input.url } } as const;
            const bytes = Buffer.from(PNG);
            if (corrupt) bytes[bytes.length - 1]! ^= 1;
            writeFileSync(path, bytes);
            yield { type: 'frame', path } as const;
            deliveredBeforeResult &&= frames.get(input.id) === path && progress.has(input.id) && !results.has(input.id);
            yield { type: 'result', result: {
              ok: true, summary: `Read ${name}`, artifacts: [{ path, sha256: screenshotHash }],
            } } as const;
          }
          return { events: events(), inbox() {} };
        },
      });
      const cloud = Object.values(policy.providers).find(provider => provider.runtime === 'cloud');
      if (!cloud) return { ok: false, diff: 'Browser policy omitted the cloud overflow provider' };
      const cloudDriver: BrowserDriver = {
        provider: cloud.id,
        isolation: 'remote',
        async probe() { return { ok: true }; },
        async visit({ url, screenshotPath }) {
          cloudRequests.push(url);
          mkdirSync(dirname(screenshotPath), { recursive: true });
          writeFileSync(screenshotPath, PNG);
          return {
            url, screenshotPath, title: 'Overflow document', text: 'Read overflow document',
            session: { provider: cloud.id, isolation: 'remote', profile: null, ownership: 'agent', foreignTabs: 0 },
          };
        },
      };
      const drivers: Record<string, BrowserDriver> = { [cloud.id]: cloudDriver };
      for (const provider of policy.localOrder) {
        drivers[provider] = {
          provider,
          isolation: 'machine',
          async probe() { return { ok: true }; },
          async visit() {
            localMemoryMb++;
            throw new Error('The synthetic desktop was already at its browser memory budget');
          },
        };
      }
      const common = { policy, store, ledger, remoteRunner, localMemoryMb: () => localMemoryMb, drivers };
      const visits = Array.from({ length: 10 }, (_, i) => ({ url: new URL(`document-${i + 1}`, world.document_origin).href }));
      recorder.step('Watch live progress and screenshots as the fleet reads ten documents');
      const fleet = await runBrowserFleet({ ...common, visits, hosts: world.browser_hosts, runId: 'fleet' });
      if (!fleet.ok || fleet.visits.length !== visits.length
        || visitedHosts.size !== world.browser_hosts.length || !deliveredBeforeResult) {
        return { ok: false, diff: 'The fleet did not complete all visits across both hosts with live watch delivery' };
      }
      if (fleet.visits.some(({ url, workerId, screenshotPath, summary }) => {
        const name = new URL(url).pathname.slice(1);
        return !workerId || screenshotPath !== join(output, `${name}.png`) || frames.get(workerId) !== screenshotPath
          || summary !== `Read ${name}` || results.get(workerId) !== summary || !readFileSync(screenshotPath).equals(PNG);
      })) {
        return { ok: false, diff: 'The desktop subscriber did not receive each document result and screenshot' };
      }
      const localMemoryDeltaMiB = fleet.localMemoryAfterMb - fleet.localMemoryBeforeMb;
      if (localMemoryDeltaMiB !== 0 || fleet.localMemoryAfterMb > budget || cloudRequests.length !== 0) {
        return { ok: false, diff: 'Remote visits exceeded the local memory budget or consumed cloud capacity' };
      }
      recorder.event(SIMKIT_METRIC_EVENT, { visits: fleet.visits.length, screenshots: frames.size, cloudVisits: cloudRequests.length, localMemoryDeltaMiB });

      recorder.step('Reassign a visit after the actor screenshot fails digest verification');
      const recovered = await runBrowserFleet({
        ...common, visits: visits.slice(0, 1), hosts: world.browser_hosts, runId: 'corrupt-frame',
      });
      const visit = recovered.visits[0];
      if (!recovered.ok || recovered.autopsies.length !== 1 || recovered.autopsies[0]?.host !== world.browser_hosts[0]
        || visit?.host !== world.browser_hosts[1] || !visit.screenshotPath || !readFileSync(visit.screenshotPath).equals(PNG)) {
        return { ok: false, diff: 'The fleet did not replace the corrupted actor screenshot with a verified screenshot' };
      }

      recorder.step('Require a policy-approved reason before using cloud overflow');
      const requestedOverflow = { ...common, hosts: [], visits: visits.slice(0, 1), overflowReason: 'parallel-over-local' };
      const denied = await runBrowserFleet({
        ...requestedOverflow, runId: 'overflow-denied', policy: { ...policy, overflowReasons: [] },
      });
      if (denied.ok || cloudRequests.length !== 0) return { ok: false, diff: 'Cloud ran with an overflow reason outside policy' };
      const allowed = await runBrowserFleet({ ...requestedOverflow, runId: 'overflow-allowed' });
      if (!allowed.ok || cloudRequests.at(0) !== requestedOverflow.visits[0]?.url || cloudRequests.at(1) !== undefined) return { ok: false, diff: 'Cloud did not run with its allowed overflow reason' };
      return { ok: true };
    } finally {
      unsubscribe();
      store.close();
    }
  },
}];
