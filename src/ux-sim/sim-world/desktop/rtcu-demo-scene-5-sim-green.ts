import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { authorizeTailnetRequest } from '../../../remote-helper/tailnet-helper.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as recipes } from './goal-rtcu-recipe-replay-proof.js';
import { simWorldScenarios as screens } from './rtcu-unexpected-screen-dryrun.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-DEMO-SCENE-5-SIM-GREEN',
  title: 'The second run is faster: reuse the recipe, recover unreachable hosts, require consent',
  async run(ctx) {
    // Compose the existing real entry-point proofs, each with private state. Their
    // assertions exercise the recipe store/bench and the masked vision-plan runner.
    for (const [name, scene] of [['recipe', recipes[0]], ['screen', screens[0]]] as const) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scene!.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    const policy = runnerPolicy();
    const hosts = [0, 1].map(slot => ({
      host: `sim-${ctx.seed}-${slot}`, health: 'healthy' as const, roles: [],
      tags: [policy.host_tag, `role:${policy.host_role}`], hq: false, paid: false, paidApproved: false,
    }));
    // Vary which fact is unavailable across the two seeds; no operational host literal.
    if (ctx.seed % 2 === 0) hosts.reverse();
    const store = winStore(ctx.universeRoot, () => 'b'.repeat(40));
    const base = { root: ctx.universeRoot, store, head: 'a'.repeat(40), scenario: 'first-run-no-wsl', hosts };
    const probes: string[] = [], deployments: string[] = [];
    let selectedDir = '';
    const outcome = await runScenario({ ...base, pr: 801, transport(host, dir) {
      return {
        async probe() {
          probes.push(host);
          if (host === hosts[0]!.host) throw new Error('synthetic disconnect');
        },
        async deploy() { deployments.push(host); selectedDir = dir; },
        async *run() { yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 }); },
        async stop() { return true; },
        async fetch() { throw new Error('no artifacts expected'); },
      };
    } });
    assert.deepEqual(probes, hosts.map(h => h.host));
    assert.deepEqual(deployments, [hosts[1]!.host]);
    assert.equal(outcome.result, 'needs-human');
    assert.equal(outcome.reason, 'uac');
    assert.deepEqual(JSON.parse(readFileSync(join(selectedDir, 'preflight.json'), 'utf8')),
      [{ slot: 0, reachable: false }, { slot: 1, reachable: true }]);
    // All unavailable: no deployment. A deployment (preparation) failure fails over to the next
    // candidate through the single failover loop; run() itself is never retried.
    for (const unavailable of [true, false]) {
      const tried: string[] = [], deployed: string[] = [];
      const result = await runScenario({ ...base, pr: unavailable ? 802 : 803, transport(host) {
        return {
          async probe() { tried.push(host); if (unavailable) throw new Error('offline'); },
          async deploy() { deployed.push(host); throw new Error('deployment interrupted'); },
          async *run() { throw new Error('must not run'); },
          async stop() { return true; },
          async fetch() { throw new Error('must not fetch'); },
        };
      } });
      assert.deepEqual(tried, hosts.map(h => h.host));
      assert.deepEqual(deployed, unavailable ? [] : hosts.map(h => h.host));
      assert.equal(result.result, unavailable ? 'needs-human' : 'fail');
    }
    // The shipped authorization kernel must deny even an allowlisted support peer
    // until the owner consents. The connection is a counted synthetic boundary.
    const identity = { node: hosts[1]!.host, user: `support-${ctx.seed}`, tags: hosts[1]!.tags };
    const access = { owner: `owner-${ctx.seed}`, allowedNodes: [identity.node], allowedTags: identity.tags, consents: [] as string[] };
    const audit: string[] = [];
    let connections = 0;
    const connect = async () => {
      if (await authorizeTailnetRequest({ peer: identity.node, verb: 'remote-support', args: [] }, access,
        { whois: async () => identity, audit: verdict => audit.push(verdict) })) connections++;
    };
    await connect();
    assert.equal(connections, 0);
    access.consents.push(identity.user);
    await connect();
    assert.equal(connections, 1);
    assert.deepEqual(audit, ['deny', 'allow']);
    ctx.recorder.event('rtcu.demo.scene5', { fallback: true, unconsentedConnections: 0, consentedConnections: connections });
    return { ok: true };
  },
}];
