import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-SPOT-AWS-12231416-A570F092-2612241027',
  title: 'Unconfirmed spot retirement does not hold host sanity',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'host-check-')), ledger = resourceLedgerPath(root), now = new Date();
      const names = ['spot-aws-12231416-a570f092', 'spot-good'];
      const events = names.map(host => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
        actor: { id: 'host:' + host, host, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
          meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:aws'] } } }));
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, events.map(event => JSON.stringify(event)).join('\n') + '\n');
      const dir = join(root, 'host-registry/reconcile'); mkdirSync(dir, { recursive: true });
      const matches = names.map(host => ({ host, provider: 'aws', id: host + '-id', state: 'RUNNING' }));
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['aws'], unavailable: [], matches,
        drift: matches.map(m => ({ kind: 'retired-still-running', host: m.host, provider: 'aws' })) }));
      const retired: string[] = [];
      const run = (hang = false) => sanityTick({ root, ledger, now, apply: true, budgetMs: 2000,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! }, panes: () => [],
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }),
        retire: async host => { if (host === 'spot-aws-12231416-a570f092') { if (hang) await new Promise<void>(() => {}); throw Error('Retirement unconfirmed'); } retired.push(host); } });
      const first = await run();
      assert.deepEqual(first.errors, ['spot-aws-12231416-a570f092: Error: Retirement unconfirmed']);
      assert.equal(first.outcome, 'ok');
      assert.deepEqual(retired, ['spot-good']);
      const second = await run();
      assert.equal(second.outcome, 'ok');
      assert.deepEqual(retired, ['spot-good']);
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.deepEqual(saved.failedItems['spot-aws-12231416-a570f092'], { why: 'Error: Retirement unconfirmed', runs: 2 });
      const started = performance.now(), timed = await run(true);
      assert.ok(performance.now() - started < 3000, 'hung retirement must end within the run limit');
      assert.deepEqual(timed.errors, ['spot-aws-12231416-a570f092: Error: retire(over budget)']);
      assert.equal(timed.outcome, 'ok');
      assert.deepEqual(retired, ['spot-good']);
      ctx.recorder.event('host-check.replay', { errors: first.errors, timeout: timed.errors, retired, runs: 3 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
