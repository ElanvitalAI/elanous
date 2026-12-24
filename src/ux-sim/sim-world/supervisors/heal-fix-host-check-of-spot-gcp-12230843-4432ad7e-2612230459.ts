import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12230843-4432AD7E-2612230459',
  title: 'A spot identity mismatch does not hold host sanity',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'host-check-')), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-gcp-12230843-4432ad7e', 'spot-good'];
      const events = names.map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
        actor: { id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
          meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] } } }));
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, events.map(event => JSON.stringify(event)).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile'); mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })) }));
      const retired: string[] = [];
      const run = () => sanityTick({ root, ledger, now, apply: true, budgetMs: 60_000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        retire: async host => { if (host === 'spot-gcp-12230843-4432ad7e') throw Error('Spot fleet identity mismatch'); retired.push(host); } });
      const first = await run();
      assert.deepEqual(first.errors, ['spot-gcp-12230843-4432ad7e: Error: Spot fleet identity mismatch'], `first errors: ${JSON.stringify(first.errors)}`);
      assert.deepEqual(retired, ['spot-good']);
      const second = await run();
      assert.equal(second.outcome, 'ok');
      assert.deepEqual(retired, ['spot-good']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-gcp-12230843-4432ad7e'], { why: 'Error: Spot fleet identity mismatch', runs: 2 });
      ctx.recorder.event('host-check.replay', { errors: first.errors, retired, runs: 2 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
