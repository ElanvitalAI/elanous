import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldScenarios as original } from './heal-fix-host-check-of-spot-gcp-12231739-4e9490f3-2612270032.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-C98DCDB233',
  title: 'A refusal and an uncertain retirement have distinct outcomes',
  async run(ctx) {
    try {
      const replay = await original[0]!.run(ctx);
      assert.equal(replay?.ok, true, 'the existing host-check scene must still pass');
      const root = join(ctx.universeRoot, 'uncertain'), ledger = resourceLedgerPath(root), now = new Date();
      recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'SIM', actor: {
        id: 'host:spot-a', host: 'spot-a', kind: 'host', mode: 'owner', registered: true, declaredState: 'off',
        meta: { registryState: 'retired', tags: ['billing:spot', 'cloud:gcp'] },
      } }], ledger);
      const dir = join(root, 'host-registry/reconcile');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['gcp'], unavailable: [],
        matches: [{ host: 'spot-a', provider: 'gcp', id: 'instance-a', state: 'RUNNING' }],
        drift: [{ kind: 'retired-still-running', host: 'spot-a', provider: 'gcp' }] }));
      const options = { root, ledger, now, apply: true,
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! },
        federation: () => ({ hosts: [], seats: {}, path: join(root, 'federation.yaml') }), panes: () => [] };
      const failed = await sanityTick({ ...options, retire: async () => { throw Error('interrupted'); } });
      assert.deepEqual(failed.errors, ['spot-a: Error: interrupted']);
      const budgetMs = 1000; // source: #57539 — short fixture budget for an interrupted retirement
      let started!: () => void, finish!: () => void;
      const began = new Promise<void>(resolve => { started = resolve; });
      const gate = new Promise<void>(resolve => { finish = resolve; });
      const tick = sanityTick({ ...options, budgetMs, retire: async () => { started(); await gate; } });
      try {
        await Promise.race([began, tick.then(() => { throw Error('retirement did not start'); })]);
        assert.deepEqual((await tick).errors, ['spot-a: Error: retire(over budget)']);
        const journal = JSON.parse(readFileSync(join(root, 'host-registry/sanity-retirements.json'), 'utf8'));
        assert.equal(journal.pending[0].uncertain, true);
        let calls = 0;
        const retry = await sanityTick({ ...options, budgetMs, retire: async () => { calls++; } });
        assert.deepEqual(retry.errors, ['spot-a: Error: Retirement outcome unknown; previous attempt may still be running']);
        assert.equal(calls, 0, 'an uncertain operation must not be retried');
      } finally { finish(); }
      ctx.recorder.event('uncertain-retirement', { duplicateCalls: 0 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
