import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-HOST-CHECK-OF-HEAL-SANITY-OVERDUE-2612261947',
  title: 'Replay a busy incident ledger without stopping host checks',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'heal-busy'), ledger = resourceLedgerPath(root);
      const now = new Date(), host = 'worker-a', other = 'worker-b';
      recordWorldEvents([host, other].map(h => ({ event: 'world-actor' as const, at: now.toISOString(), by: 'SIM',
        actor: { id: 'host:' + h, host: h, kind: 'host' as const, mode: 'owner' as const, registered: true, declaredState: 'live' as const,
          meta: { registryState: 'active', registryHealth: 'ready', tags: ['billing:owned'] } } })), ledger);
      mkdirSync(join(root, 'host-registry'), { recursive: true });
      writeFileSync(join(root, 'host-registry/sanity.json'), JSON.stringify({ since: { 'registered-not-declared/worker-a/synthetic': +now - 31 * 60_000 } }));
      const policy = { ...loadIncidentPolicy().policy!, lockWaitMs: 15, lockPollMs: 2, lockStaleEmptyMs: 500 };
      const io = { stateRoot: root, policy };
      mkdirSync(join(root, 'incidents'), { recursive: true });
      writeFileSync(join(root, 'incidents', policy.domain + '.lock'), '');
      const visited: string[] = [];
      const run = (at: Date) => sanityTick({ root, ledger, now: at, apply: true, scheduled: true, budgetMs: 2000, io,
        panes: () => [], federation: () => { throw Error('synthetic federation unavailable'); },
        body: async h => { visited.push(h); return { at: +at, pins: {}, idleCpuShare: 0, effectiveFreeCores: 4 }; },
      });
      const first = await run(now);
      assert.ok(first.errors.includes('heal:sanity-overdue: incident refused: ledger busy'), JSON.stringify(first.errors));
      assert.equal(first.outcome, 'ok');
      assert.ok(visited.includes('worker-b'), JSON.stringify(visited));
      const saved = JSON.parse(readFileSync(join(root, 'host-registry/sanity.json'), 'utf8'));
      assert.equal(saved.failedItems['heal:sanity-overdue'].why, 'incident refused: ledger busy');
      await new Promise(resolve => setTimeout(resolve, 600));
      const second = await run(new Date(+now + 6 * 60_000));
      assert.equal(second.outcome, 'ok');
      assert.ok(!second.errors.includes('heal:sanity-overdue: incident refused: ledger busy'), JSON.stringify(second.errors));
      assert.ok(readIncidents(io).some(i => i.key === 'heal:sanity-overdue' && i.owner === 'HEAL'));
      ctx.recorder.event('heal-busy.replay', { errors: first.errors, visited, reopened: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
