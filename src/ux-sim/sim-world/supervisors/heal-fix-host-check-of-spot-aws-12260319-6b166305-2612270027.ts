import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { notToRetire, sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-AWS-12260319-6B166305-2612270027',
  title: 'A ready AWS spot host refusal leaves another host working',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'aws-host-check'), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-aws-12260319-6b166305', 'spot-aws-other'];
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
      assert.deepEqual(first.errors, ['spot-aws-12260319-6b166305: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-aws-other']);
      const second = await run();
      assert.deepEqual(second.errors, ['spot-aws-12260319-6b166305: Error: unknown: the fleet list still uses it (ready)']);
      assert.deepEqual(retired, ['spot-aws-other']);
      assert.deepEqual(goals, ['spot-aws-12260319-6b166305']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-aws-12260319-6b166305'], { why: 'Error: unknown: the fleet list still uses it (ready)', runs: 2, cell: 'CELL-1' });
      // Replay a host that never answers on a separate census: its wait must end,
      // but the same external operation must not be launched a second time.
      const hungRoot = join(ctx.universeRoot, 'hung-host-check'), hungLedger = resourceLedgerPath(hungRoot);
      mkdirSync(dirname(hungLedger), { recursive: true });
      writeFileSync(hungLedger, readFileSync(ledger));
      const hungDir = join(hungRoot, 'host-registry/reconcile');
      mkdirSync(hungDir, { recursive: true });
      writeFileSync(join(hungDir, 'last.json'), readFileSync(join(dir, 'last.json')));
      let finish!: () => void, calls = 0;
      const gate = new Promise<void>(resolve => { finish = resolve; });
      const worked: string[] = [];
      const hungRun = () => sanityTick({ root: hungRoot, ledger: hungLedger, now, apply: true, budgetMs: 1200,
        io: { stateRoot: hungRoot, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(hungRoot, 'federation.yaml') }),
        retire: async host => { if (host === 'spot-aws-12260319-6b166305') { calls++; await gate; } else worked.push(host); },
      });
      const started = performance.now(), timed = await hungRun();
      assert.ok(performance.now() - started < 3000, 'hung retirement releases the line within the limit');
      assert.deepEqual(timed.errors, ['spot-aws-12260319-6b166305: Error: retire(over budget)']);
      assert.deepEqual(worked, ['spot-aws-other']);
      const held = await hungRun();
      assert.equal(calls, 1, 'a still-running retirement is never launched twice');
      assert.ok(held.errors.some(error => error.startsWith('spot-aws-12260319-6b166305: ')));
      finish();
      await new Promise(resolve => setTimeout(resolve, 20));
      const after = await hungRun();
      assert.deepEqual(after.errors, []);
      assert.equal(calls, 1, 'a late success is consumed without launching again');
      assert.deepEqual(worked, ['spot-aws-other']);
      ctx.recorder.event('aws-host-check.replay', { errors: first.errors, timed: timed.errors, retired, goals, calls });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];