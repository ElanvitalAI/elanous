import { strict as assert } from 'node:assert';
import { join, resolve } from 'node:path';
import { readLlmPackRaw } from '../../../kit/resource-facts/llm-pack.js';
import { lintLlmPack } from '../../../kit/resource-facts/llm-pack-lint.js';
import { liveRoleActors, modelForIn } from '../../../kit/resource-facts/llm-roles.js';
import { resolveFacts, type ActorLike } from '../../../kit/resource-facts/facts.js';
import { hostsFor, repoMissingQuarantineRecords } from '../../../kit/resource-facts/route.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-TESTS-ROOM-AND-FACTS',
  title: 'Registered organization sensor has a brain tier',
  async run(ctx) {
    const pack = readLlmPackRaw(join(resolve(import.meta.dir, '../../../..'), 'graphs/policies/llm'));
    assert.deepEqual(pack.errors, []);
    const actors = liveRoleActors();
    assert.equal(actors.some(a => a.address === 'ORG-SENSOR'), true);
    assert.deepEqual(lintLlmPack(pack.raw!, { actors, requireRoles: true }), []);
    assert.ok(modelForIn(pack.raw!, { address: 'ORG-SENSOR' }, 'subscription'));
    assert.ok(modelForIn(pack.raw!, { address: 'ORG-SENSOR' }, 'no-subscription'));
    const readiness = { verdict: 'ready', at: new Date().toISOString(), failed: [], passed: ['base', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn'] };
    const actor = (host: string, bootPush: string, repoMissingStreak: number): ActorLike => ({
      kind: 'host', id: `host:${host}`, host, declaredState: 'live', state: 'active', reason: null,
      meta: { roles: ['gate', 'test'], paid: true, paidApproved: true, health: 'healthy', diskFreeMb: 100_000, preemptible: true, bootPush, repoMissingStreak, readiness },
    });
    const facts = resolveFacts({ actors: [actor('spot-broken', 'missing', 2), actor('spot-ready', 'ok', 0)], policy: null, ledger: null });
    const probed: string[] = [];
    const probe = (host: string) => { probed.push(host); return { host, reachable: true, load1: 1, ncpu: 8, diskFreeMb: 100_000 }; };
    assert.deepEqual(hostsFor('pregate', { facts, capacity: null, probe }), ['spot-ready']);
    assert.deepEqual(probed, ['spot-ready']);
    assert.deepEqual(hostsFor('tsc', { facts, capacity: null, probe }), ['spot-ready']);
    assert.deepEqual(repoMissingQuarantineRecords(facts.hosts), [{ host: 'spot-broken', state: 'off', replace: true, reason: 'repository does not exist' }]);
    ctx.recorder.event('spot-boot-routing', { probed });
    ctx.recorder.event('org-sensor-tier', { registered: true });
    return { ok: true };
  },
}];
