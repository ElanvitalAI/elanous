import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12230800-A2A32CD9-2612230656',
  title: 'Replay host check of spot-gcp-12230800-a2a32cd9 without holding the line',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'host-check-')), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-gcp-12230800-a2a32cd9', 'spot-good'];
      const events = [
        ...names.map(host => ({
          event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
          actor: {
            id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
            meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
          },
        })),
        {
          event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
          actor: {
            id: 'host:worker', host: 'worker', kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
            meta: {
              registryState: 'active', registryHealth: 'ready', tags: ['billing:owned'],
              readiness: { at: now.toISOString(), verdict: 'not-ready', passed: [], failed: ['disk'] },
            },
          },
        },
      ];
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, events.map(event => JSON.stringify(event)).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile');
      mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({
        at: now.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })),
      }));
      const retired: string[] = [], goals: string[] = [];
      const run = (hang = false) => sanityTick({
        root, ledger, now, apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        goal: item => { goals.push(item); return 'CELL-1'; },
        retire: async host => {
          if (host === 'spot-gcp-12230800-a2a32cd9') {
            if (hang) await new Promise<void>(() => {});
            throw Error('Spot fleet identity mismatch');
          }
          retired.push(host);
        },
      });
      const first = await run();
      assert.deepEqual(first.errors, ['spot-gcp-12230800-a2a32cd9: Error: Spot fleet identity mismatch'], `first errors: ${JSON.stringify(first.errors)}`);
      assert.equal(first.outcome, 'ok');
      assert.deepEqual(retired, ['spot-good']);
      assert.equal(foldWorld(readResourceLedger(ledger), now).actors.find(a => a.id === 'host:worker')?.meta.registryHealth, 'degraded');

      const second = await run();
      assert.equal(second.outcome, 'ok');
      assert.deepEqual(retired, ['spot-good']);
      assert.deepEqual(goals, ['spot-gcp-12230800-a2a32cd9']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-gcp-12230800-a2a32cd9'], { why: 'Error: Spot fleet identity mismatch', runs: 2, cell: 'CELL-1' });

      const started = performance.now(), timed = await run(true);
      assert.ok(performance.now() - started < 3000, 'hung retirement must end within the run limit');
      assert.deepEqual(timed.errors, ['spot-gcp-12230800-a2a32cd9: Error: retire(over budget)']);
      assert.equal(timed.outcome, 'ok');
      assert.deepEqual(retired, ['spot-good']);

      ctx.recorder.event('host-check.replay', { errors: first.errors, timeout: timed.errors, retired, goals, runs: 3 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
