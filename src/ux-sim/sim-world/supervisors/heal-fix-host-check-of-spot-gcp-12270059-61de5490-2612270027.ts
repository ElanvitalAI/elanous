import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { notToRetire, sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12270059-61DE5490-2612270027',
  title: 'A ready spot refusal does not stop another host',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'host-check'), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-gcp-12270059-61de5490', 'spot-good'];
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, names.map(host => JSON.stringify({ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
      } })).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile'); mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      const fleet = names.map(host => ({ host, provider: 'gcp', market: 'spot', instanceId: host + '-id', state: host === names[0] ? 'ready' : 'retired' }));
      const retired: string[] = [], goals: string[] = [], calls: string[] = [];
      const run = (elapsed = 0) => sanityTick({ root, ledger, now: new Date(+now + elapsed), apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        goal: item => { goals.push(item); return 'CELL-1'; },
        retire: async (host, provider, instance) => {
          calls.push(host);
          const why = notToRetire(fleet, ['ready'], host, provider, instance);
          if (why) throw Error(why);
          retired.push(host);
        },
      });
      const first = await run();
      assert.deepEqual(first.errors, ['spot-gcp-12270059-61de5490: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-good']);
      const second = await run(299999);
      assert.deepEqual(second.errors, ['spot-gcp-12270059-61de5490: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-good']);
      assert.deepEqual(goals, ['spot-gcp-12270059-61de5490']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-gcp-12270059-61de5490'], { why: 'Error: unknown: the fleet list still uses it (ready)', runs: 2, cell: 'CELL-1' });
      assert.deepEqual(calls, ['spot-gcp-12270059-61de5490', 'spot-good']);
      fleet[0]!.state = 'retired';
      const third = await run(300000);
      assert.deepEqual(third.errors, []);
      assert.deepEqual(calls, ['spot-gcp-12270059-61de5490', 'spot-good', 'spot-gcp-12270059-61de5490']);
      assert.deepEqual(retired, ['spot-good', 'spot-gcp-12270059-61de5490']);
      const journal = JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8'));
      assert.deepEqual(journal.pending, []);
      ctx.recorder.event('ready-host.replay', { errors: first.errors, retired, goals });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
