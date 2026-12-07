import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorldBridge } from '../../../browser-world/bridge.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import type { BrowserDriver } from '../../../nexus/worker-registry/browser-drivers.js';
import { createBrowserLedger, parseBrowserWorkerPolicy, routeBrowserTask } from '../../../nexus/worker-registry/browser-providers.js';
import type { SimWorldScenario } from '../types.js';

export const scenario: SimWorldScenario = {
  id: 'ELAN-ASK-FIRST-RULES',
  title: 'Elanous keeps browser actions with the person and uses cloud for overflow',
  async run({ recorder }) {
    const dir = mkdtempSync(join(tmpdir(), 'elan-ask-first-'));
    const now = () => new Date('2026-12-07T00:00:00Z');
    const fail = (reason: string) => ({ ok: false as const, reason, diff: reason });
    try {
      let actions = 0;
      const unexpectedAction = async () => {
        actions++;
        return { ok: false, text: 'Unexpected action in the approval scene.' };
      };
      const bridge = new WorldBridge({
        configDir: dir, home: dir, surface: 'companion', policy: parseWorldPolicy(), now,
        ports: {
          listTools: async () => [],
          callTool: unexpectedAction, runLocal: unexpectedAction, runCli: unexpectedAction,
        },
      });
      const page = { url: 'https://example.test/quote', title: 'Quote' };
      const card = bridge.requestBrowserConfirmation('click', '#submit', { x: 30, y: 20, label: 'Submit quote' }, page);
      const pending = bridge.ledger.cards({ status: 'pending' }).some(row => row.id === card.cardId);
      const decision = await bridge.decide(card.cardId, 'approve', 'desktop');
      recorder.event('browser.action-decision', { pending, status: decision.status, text: decision.text, actions });
      if (!pending || decision.text !== 'Approved. Complete this action in the browser tab.' || actions !== 0) {
        return fail('Elanous did not keep the confirmed submission with the person.');
      }

      const policy = parseBrowserWorkerPolicy();
      const cloud = Object.values(policy.providers).find(provider => provider.runtime === 'cloud');
      if (!cloud || policy.localOrder.length === 0) return fail('Browser policy needs a local route and a cloud overflow slot.');

      let localAvailable = true;
      let cloudProbes = 0;
      const drivers: Record<string, BrowserDriver> = {};
      for (const provider of Object.values(policy.providers)) {
        const remote = provider.runtime === 'cloud';
        drivers[provider.id] = {
          provider: provider.id, isolation: provider.session,
          async probe() {
            if (remote) cloudProbes++;
            return remote || localAvailable
              ? { ok: true }
              : { ok: false, code: 'unavailable', reason: 'Synthetic machine outage' };
          },
          async visit() { throw new Error('Routing does not visit a page.'); },
        };
      }
      const ledger = createBrowserLedger(join(dir, 'workers'));
      const route = (runId: string, requested?: string) =>
        routeBrowserTask({ policy, drivers, ledger, runId, now, requested, friction: [] });
      const local = await route('local-available');
      const direct = await route('direct-cloud', cloud.id);
      const localObservation = { local, direct, cloudProbes };
      recorder.event('browser.local-available', localObservation);
      if (local.kind !== 'run' || local.overflow !== null || local.candidates.includes(cloud.id)
        || direct.kind !== 'card' || direct.card.reason !== 'overflow-reason-required' || localObservation.cloudProbes !== 0) {
        return fail('The cloud provider was eligible without an overflow reason.');
      }

      localAvailable = false;
      const overflow = await route('local-unavailable');
      recorder.event('browser.local-unavailable', { overflow, cloudProbes });
      if (overflow.kind !== 'run' || overflow.overflow !== 'local-unavailable'
        || overflow.candidates.length !== 1 || overflow.candidates[0] !== cloud.id || cloudProbes !== 1) {
        return fail('The configured overflow provider did not receive the local outage.');
      }
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};

export const simWorldScenarios = [scenario];
