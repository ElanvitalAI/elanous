import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanityTick, notToRetire } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const bad = 'spot-gcp-12281512-7fc0a213';
const good = 'spot-gcp-unrelated';
const refusal = `${bad}: Error: unknown: the fleet list still uses it (ready)`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-GCP-12281512-7FC0A213-2612281406',
  title: 'Stop host check refusal from holding the line',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'host-check'), ledger = resourceLedgerPath(root), start = new Date();
      recordWorldEvents([bad, good].map(host => ({ event: 'world-actor' as const, at: start.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true,
        declaredState: 'live' as const, meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
      } })), ledger);
      const matches = [bad, good].map(host => ({ host, provider: 'gcp', id: host + '-id', state: 'RUNNING' }));
      mkdirSync(join(root, 'host-registry/reconcile'), { recursive: true });
      writeFileSync(join(root, 'host-registry/reconcile/last.json'), JSON.stringify({
        at: start.toISOString(), measured: ['gcp'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'gcp' })),
      }));

      let fleetState = 'ready';
      const calls: string[] = [];
      const tick = (elapsed: number) => sanityTick({
        root, ledger, now: new Date(+start + elapsed), apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        retire: async (host, provider, instance) => {
          calls.push(host);
          if (host === bad) {
            const reason = notToRetire([{ host, provider, instanceId: instance, market: 'spot', state: fleetState }], ['ready'], host, provider, instance);
            if (reason) throw Error(reason);
          }
        },
      });

      const started = performance.now();
      const first = await tick(0);
      assert.ok(performance.now() - started < 5000, 'affected host check ends within the bounded time');
      assert.deepEqual(first.errors, [refusal], 'the ready refusal remains visible');
      assert.deepEqual(calls, [bad, good], 'unrelated work continues and only the affected retirement is refused');

      const held = await tick(299999);
      assert.deepEqual(held.errors, [refusal], 'the refusal remains visible while its retry is held');
      assert.deepEqual(calls, [bad, good], 'the held host does not block or retry before its limit');
      const persisted = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(persisted.errors, [refusal], 'the report keeps the refusal reason');

      fleetState = 'drained';
      const afterLimit = await tick(300000);
      assert.deepEqual(afterLimit.errors, [], 'the affected check retries automatically after the limit');
      assert.deepEqual(calls, [bad, good, bad], 'the in-use ready host was never retired');
      assert.deepEqual(JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8')).pending, [], 'no manual release is required');
      ctx.recorder.event('host-check.replay', { refusal, calls, retryMs: 300000 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
