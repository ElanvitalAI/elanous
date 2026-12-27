import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { notToRetire, sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-AWS-12261519-70F0E6B7-2612262246',
  title: 'AWS ready host refusal leaves another host working',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'aws-refusal'), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-aws-12261519-70f0e6b7', 'spot-aws-other'];
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, names.map(host => JSON.stringify({ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] },
      } })).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile');
      mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'aws', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['aws'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'aws' })) }));
      const fleet = names.map(host => ({ host, provider: 'aws', market: 'spot', instanceId: host + '-id', state: host === names[0] ? 'ready' : 'retired' }));
      const retired: string[] = [], goals: string[] = [];
      let finish!: () => void;
      const gate = new Promise<void>(resolve => { finish = resolve; });
      const run = (hang = false) => sanityTick({ root, ledger, now, apply: true, budgetMs: 1000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        goal: item => { goals.push(item); return 'CELL-1'; },
        retire: async (host, provider, instance) => {
          if (hang && host === 'spot-aws-12261519-70f0e6b7') await gate;
          const why = notToRetire(fleet, ['ready'], host, provider, instance);
          if (why) throw Error(why);
          retired.push(host);
        },
      });
      const first = await run();
      assert.deepEqual(first.errors, ['spot-aws-12261519-70f0e6b7: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-aws-other']);
      const second = await run();
      assert.deepEqual(second.errors, ['spot-aws-12261519-70f0e6b7: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-aws-other']);
      assert.deepEqual(goals, ['spot-aws-12261519-70f0e6b7']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-aws-12261519-70f0e6b7'], { why: 'Error: unknown: the fleet list still uses it (ready)', runs: 2, cell: 'CELL-1' });
      appendFileSync(ledger, JSON.stringify({ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:spot-aws-next', host: 'spot-aws-next', kind: 'host', mode: 'owner', registered: true, declaredState: 'live',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] },
      } }) + '\n');
      fleet.push({ host: 'spot-aws-next', provider: 'aws', market: 'spot', instanceId: 'spot-aws-next-id', state: 'retired' });
      matches.push({ host: 'spot-aws-next', provider: 'aws', id: 'spot-aws-next-id', state: 'RUNNING' });
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['aws'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'aws' })) }));
      const blocked = run(true);
      const answer = await Promise.race([blocked, new Promise<null>(resolve => setTimeout(() => resolve(null), 1400))]);
      try {
        assert.ok(answer, 'hung retirement must finish within its 1000ms budget');
        assert.deepEqual(answer.errors, ['spot-aws-12261519-70f0e6b7: Error: retire(over budget)']);
        assert.deepEqual(retired, ['spot-aws-other', 'spot-aws-next']);
        const persisted = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
        assert.equal(persisted.failedItems['spot-aws-12261519-70f0e6b7'].why, 'Error: retire(over budget)');
        const next = await run(true);
        assert.deepEqual(next.errors, ['spot-aws-12261519-70f0e6b7: Error: Retirement outcome unknown; previous attempt may still be running']);
        assert.deepEqual(retired, ['spot-aws-other', 'spot-aws-next']);
        ctx.recorder.event('aws-refusal.replay', { errors: first.errors, timeout: answer.errors, retired, goals });
      } finally { finish(); await blocked; }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
