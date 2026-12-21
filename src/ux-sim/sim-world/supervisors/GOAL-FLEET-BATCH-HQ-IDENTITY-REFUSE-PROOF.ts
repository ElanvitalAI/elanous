import { deepStrictEqual, strictEqual } from 'node:assert';
import { parseHqDeclaration, hqHostOf } from '../../../hq/declaration.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hqHosts } from '../../../kit/resource-facts/route.js';
import { planAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import { fleetIdentity } from '../../../worker/fleet-hq.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-BATCH-HQ-IDENTITY-REFUSE-PROOF',
  title: 'Unidentified workers launch locally while declared HQ hosts refuse heavy children',
  async run(ctx) {
    const policy = loadFleetBatchPolicy();
    const goals = Array.from({ length: 7 }, (_, i) => ({ goal: `Check item ${i}` }));
    const registry = (yaml: string | null) => hqHosts(resolveFacts({
      actors: [], policy: null, tagSchema: null, hqHost: hqHostOf(parseHqDeclaration(yaml, null)),
    }));
    const declared = registry('hq: { authorityLocation: control }');
    deepStrictEqual(declared, ['control']);
    const check = async (hostname: string, hqs: string[], tailnet: string, expected: 'unknown' | 'hq') => {
      const host = { hostname, cpus: 8, load1: 0, totalRamMb: 32768, freeRamMb: 32768 };
      const { hqHost, hqIdentity } = fleetIdentity(hostname, '', hqs, () => null, tailnet);
      strictEqual(hqIdentity, expected);
      const common = { host, hqHost, hqIdentity, policy, byHost: {} };
      const launched: string[] = [];
      const result = await runFleetBatch({ ...common, goals, kind: 'child-harness', sleep: async () => {},
        fleet: {
          async spawn(req) {
            launched.push(req.goal!);
            return { ok: true, workerId: `child-${launched.length}`, driver: 'child-harness', selection: null };
          },
          async collect(workerId) {
            return { workerId, final: true, state: 'done', tail: null, cleanup: null, result: { ok: true, summary: 'Completed' } };
          },
          async stop() { throw new Error('Unexpected stop'); },
        },
      });
      const ask = planAskFleet({ ...common, requested: 'local', host: { ...host, load1: host.cpus } });
      ctx.recorder.event('fleet.hq.placement', { hostname, hqHost, hqIdentity, launched, ask });
      const protectedHost = expected === 'hq';
      deepStrictEqual(launched.sort(), protectedHost ? [] : goals.map(g => g.goal));
      deepStrictEqual(result.envelopes.map(e => e.state), goals.map(() => protectedHost ? 'refused' : 'done'));
      strictEqual(result.plan.placement.mode, protectedHost ? 'refused' : 'local');
      strictEqual(ask.substrate, protectedHost ? 'fleet' : 'local');
    };
    await check('worker', registry(null), '', 'unknown');
    await check('worker', declared, 'worker.example.invalid.', 'unknown');
    await check('CONTROL.local', declared, '', 'hq');
    await check('desktop', declared, 'control.example.invalid.', 'hq');
    return { ok: true };
  },
}];
