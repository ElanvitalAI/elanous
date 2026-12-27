// CAPTAIN-MAKES-ELANS-REST-C3: real captain start and lifecycle against a synthetic fleet.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { templateElanStart } from '../../../kit/elan-organ/live-wiring.js';
import { appendOrganEvent } from '../../../kit/elan-organ/store.js';
import { elanEvents } from '../../../kit/elan-organ/events.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { startElan, resetElanWorldCache, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { areaOf, minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-MAKES-ELANS-REST-C3', title: 'Captain reuses an available role Elan before creating one',
  async run(ctx) {
    resetElanWorldCache();
    const root = ctx.universeRoot;
    const repo = resolve(import.meta.dir, '../../../..');
    const lint = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/mice-analyst'), { triggersDir: join(repo, 'graphs/triggers') });
    assert.deepEqual(lint.errors, []);
    const template = lint.compiled!;
    assert.ok(template.task);
    const world = { ...minimalWorld({ stateRoot: root, localOrgan: 'subagent', cwd: root, universe: 'sim', envKeep: ['PATH'] }), host: { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 16, load1: 0 } };
    const area = areaOf(template.task.memory.areaKey, world, { role: 'probe' });
    assert.ok('id' in area);
    const now = () => new Date('2026-12-04T00:00:00.000Z');
    const ledger = createElanLedger(world.ledgerRoot, now);
    const base = { template: 'mice-analyst', area: area.id, goal: 'previous task', owner: 'organ:sim', parent: 'organ:sim:old', maxActive: 5, staleMs: 3600000, reuse: null };
    const q = ledger.claim({ ...base, holder: 'old-q', lane: 'q' });
    assert.ok(q.ok);
    assert.equal(q.row.id, 'elan-mice-analyst-1');
    const p = ledger.claim({ ...base, holder: 'old-p', lane: 'p' });
    assert.ok(p.ok);
    assert.equal(p.row.id, 'elan-mice-analyst-2');
    const unknown = ledger.claim({ ...base, holder: 'old-unknown', lane: 'unknown' });
    assert.ok(unknown.ok);
    assert.equal(unknown.row.id, 'elan-mice-analyst-3');
    const old = ledger.claim({ ...base, holder: 'old-explicit', lane: 'explicit', parent: 'organ:sim:no-record' });
    assert.ok(old.ok);
    assert.ok(ledger.end(old.row.id, 'old-explicit', 'done', null, 60, 5));
    assert.ok(ledger.end(unknown.row.id, 'old-unknown', 'done', null, 60, 5));
    assert.ok(ledger.end(p.row.id, 'old-p', 'done', null, 60, 5));
    assert.ok(ledger.end(q.row.id, 'old-q', 'done', null, 60, 5));
    const facts = [{ kind: 'started' as const, slot: 'old', elan: q.row.id, role: 'repro', units: ['old-q'], brain: null },
      { kind: 'started' as const, slot: 'old', elan: p.row.id, role: 'probe', units: ['old-p'], brain: null }];
    for (const event of elanEvents(facts, { spec: { id: 'sim' } as never, gen: 1, at: now().toISOString(), seq0: 0 })) appendOrganEvent(root, event);
    const store = new WorkerRegistryStore(join(root, 'registry.sqlite'), now);
    const driver: FleetDriver = { id: 'subagent', async spawn(_input, _policy, emit) { setTimeout(() => emit({ kind: 'result', ok: false, summary: 'synthetic worker failure' }), 0); return { ref: 'sim-1', registryId: 'organ:sim-1', adopt: false }; }, async collect() { return {}; }, async stop() { return 'stopped'; } };
    const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] });
    const deps: ElanDeps = { template, fleet, worldGuide: null, minimalWorld: () => world, memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now, sleep: async () => { await new Promise(r => setTimeout(r, 1)); }, log: () => undefined, holder: 'captain' };
    const start = templateElanStart(async (_id, request) => { const handle = await startElan(request, deps); return 'refused' in handle ? handle : { handle, close() {} }; }, 'organ:sim', root, () => undefined);
    try {
      const result = await start({ organ: 'sim', lease: 'slot-1', role: 'probe', template: 'mice-analyst', brain: { declared: null, grade: null, route: 'sim', family: 'sim', channel: 'acp', model: 'sim', skipped: [] }, units: [], goal: 'prepare event', lane: null });
      assert.ok(!('refused' in result), 'captain starts the role');
      assert.equal(result.elan, 'elan-mice-analyst-2', 'C1: the existing probe, not a new or repro Elan');
      assert.equal(ledger.list('mice-analyst').length, 4, 'C3: known role wins over unknown legacy row without creating an instance');
      assert.equal(ledger.get('elan-mice-analyst-2')?.generation, 2, 'E1: wake increments generation');
      assert.equal(ledger.get('elan-mice-analyst-2')?.role, 'probe', 'legacy role is persisted on claim');
      assert.equal(ledger.get('elan-mice-analyst-1')?.state, 'dormant', 'other role is untouched');
      result.stop?.('scene complete');
      await result.done;
      assert.equal(ledger.get('elan-mice-analyst-2')?.state, 'retired', 'a stopped Elan is not returned as available');
      const fresh = await start({ organ: 'sim', lease: 'slot-2', role: 'verify', template: 'mice-analyst', brain: { declared: null, grade: null, route: 'sim', family: 'sim', channel: 'acp', model: 'sim', skipped: [] }, units: [], goal: 'verify event', lane: null });
      assert.ok(!('refused' in fresh), 'captain starts a role with no available instance');
      assert.equal(fresh.elan, 'elan-mice-analyst-3', 'an unknown legacy role remains usable when no matching role exists');
      assert.equal(ledger.get(fresh.elan)?.role, 'verify', 'the new role is persisted');
      assert.equal(ledger.list('mice-analyst').length, 4);
      fresh.stop?.('scene complete');
      await fresh.done;
      // Explicit wake is also used by existing callers. This pre-role row has no surviving organ events.

      const explicit = await startElan({ goal: 'legacy wake', owner: 'organ:sim', parent: 'organ:sim:slot-4', area: { role: 'audit' }, reuse: old.row.id }, deps);
      assert.ok(!('refused' in explicit), 'explicit legacy wake starts without recoverable role evidence');
      assert.equal(explicit.id, old.row.id);
      assert.equal(ledger.get(old.row.id)?.role, 'audit');
      explicit.stop('scene complete');
      await explicit.done;
      const wrong = await startElan({ goal: 'wrong role', owner: 'organ:sim', parent: 'organ:sim:slot-5', area: { role: 'audit' }, reuse: q.row.id }, deps);
      assert.ok('refused' in wrong && wrong.refused.includes('locked'), 'explicit wake cannot borrow a known different role');
      const next = await start({ organ: 'sim', lease: 'slot-3', role: 'audit', template: 'mice-analyst', brain: { declared: null, grade: null, route: 'sim', family: 'sim', channel: 'acp', model: 'sim', skipped: [] }, units: [], goal: 'audit event', lane: null });
      assert.ok(!('refused' in next));
      assert.equal(next.elan, 'elan-mice-analyst-5', 'known different roles are not borrowed');
      next.stop?.('scene complete');
      await next.done;
      ctx.recorder.event('captain.role-reused', { elan: result.elan, fresh: fresh.elan });
      return { ok: true };
    } finally { store.close(); }
  },
}];
