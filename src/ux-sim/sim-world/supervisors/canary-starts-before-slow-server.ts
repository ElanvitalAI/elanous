// Real rail and canary, with only install and probe devices replaced.
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { probeAfterHQ } from '../../../worker/fleet-canary.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-STARTS-BEFORE-SLOW-SERVER',
  title: 'Canary starts while a server installs',
  async run(ctx) {
    const root = join(ctx.universeRoot, `canary-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const sha = 'a'.repeat(40), hq = 'mshq';
    const facts = resolveFacts({ policy: null, actors: [hq, 'fast', 'slow'].map(host => ({ id: 'host:' + host, kind: 'host' as const, host,
      declaredState: 'on' as const, state: 'on' as const, reason: null, meta: { tags: ['os:linux', 'role:hand', ...(host === hq ? ['role:hq'] : [])], registryHealth: 'ready', health: 'healthy' } })) });
    // Explicit HQ fact: the runner's OS hostname is not the registry name.
    const world = { ...facts, hosts: facts.hosts.map(h => ({ ...h, hq: h.host === hq, ncpu: 24, load1: 1, loadAt: new Date().toISOString() })) };
    const slow = Promise.withResolvers<void>(), started = Promise.withResolvers<string>();
    const errors: string[] = [], calls: string[] = [];
    let ended = false;
    const run = railLedgerRun([], { stateRoot: root, host: 'different-os-hostname', env: { ELANOUS_ACTOR: 'graph:rail', OPS_GRAPH: 'rail' },
      railAllowed: () => true, releaseStep: async () => null, readWorldFacts: () => world, out: () => {}, err: line => errors.push(line),
      installHost: async call => { calls.push(call.host); if (call.host === 'slow') { await slow.promise; return { ok: false, installedSha: null, detail: 'disk failure' }; } return { ok: true, installedSha: call.sha }; },
      afterHQ: (r, id, target, over, got) => probeAfterHQ(r, id, target, { facts: world, device: host => { started.resolve(host); throw Error('fake probe unavailable'); } }, over, got),
      afterInstall: async () => {},
    }, { worldHosts: true, railDir: join(root, 'rail'), pin: sha }).finally(() => { ended = true; });
    const timeout = new Promise<string>(resolve => setTimeout(() => resolve('timeout'), 3000));
    const first = await Promise.race([started.promise, timeout]);
    const whileSlow = !ended;
    slow.resolve();
    const rc = await run;
    assert.equal(first, 'fast', 'mandatory probe must start on the installed worker before the slow server answers');
    assert.equal(whileSlow, true, 'the rail must still be waiting for the slow server');
    assert.deepEqual(calls.sort(), ['fast', 'mshq', 'slow']);
    assert.notEqual(rc, 0, 'slow failure must not be reported as success');
    assert.ok(errors.some(line => line.includes('slow') && line.includes('disk failure')), 'slow failure must be in the same rail request');
    ctx.recorder.event('canary-before-slow', { first, whileSlow, rc });
    return { ok: true };
  },
}];
