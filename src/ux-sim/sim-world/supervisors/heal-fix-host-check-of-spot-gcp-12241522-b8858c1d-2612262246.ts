import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { notToRetire, sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12241522-B8858C1D-2612262246',
  title: 'A ready spot host refusal leaves unrelated hosts working',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'ready-host'), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-gcp-12241522-b8858c1d', 'spot-good'];
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, names.map(host => JSON.stringify({ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
      } })).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile');
      mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      const fleet = names.map(host => ({ host, provider: 'gcp', market: 'spot', instanceId: host + '-id', state: host === names[0] ? 'ready' : 'retired' }));
      const retired: string[] = [], goals: string[] = [];
      const run = () => sanityTick({ root, ledger, now, apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        goal: item => { goals.push(item); return 'CELL-1'; },
        retire: async (host, provider, instance) => {
          const why = notToRetire(fleet, ['ready'], host, provider, instance);
          if (why) throw Error(why);
          retired.push(host);
        },
      });
      const first = await run();
      assert.deepEqual(first.errors, ['spot-gcp-12241522-b8858c1d: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-good']);
      const second = await run();
      assert.deepEqual(second.errors, ['spot-gcp-12241522-b8858c1d: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-good']);
      assert.deepEqual(goals, ['spot-gcp-12241522-b8858c1d']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-gcp-12241522-b8858c1d'], { why: 'Error: unknown: the fleet list still uses it (ready)', runs: 2, cell: 'CELL-1' });
      fleet[0]!.state = 'retired';
      const third = await run();
      assert.deepEqual(third.errors, []);
      assert.deepEqual(retired, ['spot-good', 'spot-gcp-12241522-b8858c1d']);
      ctx.recorder.event('ready-host.replay', { errors: first.errors, retired, goals });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];