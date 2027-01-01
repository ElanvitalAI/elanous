import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { retireSpot, sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-AWS-12261346-05A0A295-2612300200',
  title: 'A draining AWS host refusal does not stop other hosts',
  async run(ctx) {
    const previous = process.env.ELANOUS_SEAT_STATE;
    try {
      const root = join(ctx.universeRoot, 'draining'), seat = join(root, 'seat'), now = new Date(), ledger = resourceLedgerPath(root);
      const bad = 'spot-aws-12261346-05a0a295', good = 'spot-aws-other';
      recordWorldEvents([bad, good].map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'off' as const,
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] },
      } })), ledger);
      const census = join(root, 'host-registry/reconcile/last.json');
      mkdirSync(dirname(census), { recursive: true });
      const matches = [bad, good].map(host => ({ host, provider: 'aws', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(census, JSON.stringify({ at: now.toISOString(), measured: ['aws'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'aws' })) }));
      const fleet = join(seat, 'RES/graph-state/spot-workers/fleet.json');
      mkdirSync(dirname(fleet), { recursive: true });
      writeFileSync(fleet, JSON.stringify({ workers: [{ host: bad, provider: 'aws', market: 'spot', instanceId: bad + '-id', state: 'draining' }] }));
      process.env.ELANOUS_SEAT_STATE = seat;
      const calls: string[] = [];
      const tick = () => sanityTick({ root, ledger, now, apply: true, budgetMs: 5000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: root }),
        retire: async (host, provider, instance) => { calls.push(host); if (host === bad) await retireSpot(host, provider, instance); },
      });
      const start = Date.now();
      const first = await tick();
      assert.ok(Date.now() - start < 10000, 'the check reaches a report within its bound');
      assert.deepEqual(first.errors, ['spot-aws-12261346-05a0a295: Error: unknown: the fleet list still uses it (draining)']);
      assert.deepEqual(calls, ['spot-aws-12261346-05a0a295', 'spot-aws-other'], 'unrelated host proceeds and draining host is not retired');
      const second = await tick();
      assert.deepEqual(second.errors, ['spot-aws-12261346-05a0a295: Error: unknown: the fleet list still uses it (draining)'], 'the refusal remains visible');
      assert.deepEqual(calls, ['spot-aws-12261346-05a0a295', 'spot-aws-other'], 'the same refusal does not immediately run again');
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.equal(saved.failedItems[bad].runs, 2);
      // Replay the same production entry point with only this repair removed. The source is
      // derived from the current checkout, not a historical commit or a copied implementation.
      const repo = resolve(import.meta.dir, '../../../..'), baseline = join(ctx.universeRoot, 'without-repair');
      const src = join(baseline, 'src'), guardian = join(src, 'guardian');
      mkdirSync(guardian, { recursive: true });
      for (const name of readdirSync(join(repo, 'src'))) if (name !== 'guardian') symlinkSync(join(repo, 'src', name), join(src, name));
      for (const name of readdirSync(join(repo, 'src/guardian'))) if (name !== 'host-sanity.ts') symlinkSync(join(repo, 'src/guardian', name), join(guardian, name));
      symlinkSync(join(repo, 'graphs'), join(baseline, 'graphs'));
      symlinkSync(join(repo, 'node_modules'), join(baseline, 'node_modules'));
      const source = readFileSync(join(repo, 'src/guardian/host-sanity.ts'), 'utf8');
      const repair = " || refusal.includes('unknown: the fleet list still uses it (draining)')";
      assert.equal(source.split(repair).length, 2, 'the baseline removes exactly the draining repair');
      const baselineFile = join(guardian, 'host-sanity.ts');
      writeFileSync(baselineFile, source.replace(repair, ''));
      const baselineSanity = (await import(pathToFileURL(baselineFile).href) as typeof import('../../../guardian/host-sanity.js')).sanityTick;
      const oldRoot = join(baseline, 'world'), oldLedger = resourceLedgerPath(oldRoot);
      recordWorldEvents([bad, good].map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'off' as const,
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] },
      } })), oldLedger);
      const oldCensus = join(oldRoot, 'host-registry/reconcile/last.json');
      mkdirSync(dirname(oldCensus), { recursive: true });
      writeFileSync(oldCensus, readFileSync(census));
      const baselineCalls: string[] = [];
      const oldTick = () => baselineSanity({ root: oldRoot, ledger: oldLedger, now, apply: true, budgetMs: 5000,
        io: { stateRoot: oldRoot, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: oldRoot }),
        retire: async (host, provider, instance) => { baselineCalls.push(host); if (host === bad) await retireSpot(host, provider, instance); },
      });
      const oldFirst = await oldTick(), oldSecond = await oldTick();
      assert.deepEqual(oldFirst.errors, ['spot-aws-12261346-05a0a295: Error: unknown: the fleet list still uses it (draining)']);
      assert.deepEqual(oldSecond.errors, ['spot-aws-12261346-05a0a295: Error: unknown: the fleet list still uses it (draining)']);
      assert.deepEqual(baselineCalls, ['spot-aws-12261346-05a0a295', 'spot-aws-other', 'spot-aws-12261346-05a0a295'], 'without the repair the draining refusal is immediately attempted again');
      ctx.recorder.event('draining-refusal', { errors: second.errors, calls, baselineErrors: oldSecond.errors, baselineCalls });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { if (previous === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = previous; }
  },
}];
