import { deepStrictEqual, strictEqual } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { hqHosts } from '../../../kit/resource-facts/route.js';
import { resolveSshHostIdentity } from '../../../task-orchestrator/surfaces/gate-pod-pool-policy.js';
import { batchCensus, fleetIdentity } from '../../../worker/fleet-hq.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-IDENTITY-ALIAS-HOSTNAME',
  title: 'Fleet refuses local HQ batches through SSH aliases',
  async run(ctx) {
    const ledger = join(ctx.universeRoot, 'actors.json');
    writeFileSync(ledger, JSON.stringify([{ id: 'host:control', kind: 'host', host: 'control',
      declaredState: 'active', state: 'active', reason: null, meta: { hq: true } }]));
    const hqs = hqHosts(resolveFacts({ actors: JSON.parse(readFileSync(ledger, 'utf8')), policy: null, tagSchema: null }));
    deepStrictEqual(hqs, ['control']);
    const host = { hostname: 'Desk-OS.local', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 };
    const ssh: Record<string, string> = { control: '192.0.2.7', mirror: '192.0.2.7', worker: '192.0.2.8' };
    const identify = (ip: string, world = '') => fleetIdentity(host.hostname, world, hqs, name =>
      resolveSshHostIdentity(name, (cmd, args) => {
        const address = cmd === 'ssh' && args[0] === '-G' ? ssh[args[1]!] : null;
        return address ? { status: 0, stdout: `hostname ${address}\n` } : { status: 1, stdout: '' };
      }, 'linux', host.hostname, { lan: [{ address: '192.0.2.99', internal: false }, { address: ip, internal: false }] }));
    const dispatched: string[] = [];
    let local = 0;
    let reads = 0;
    const run = async (identity: ReturnType<typeof identify>, dryRun = false) => {
      const byHost = await batchCensus(identity, async () => {
        reads++;
        return { mirror: { idle: 9, working: 0 }, worker: { idle: 1, working: 0 } };
      });
      return runFleetBatch({ host, hqHost: identity.hqHost, hqIdentity: identity.hqIdentity, byHost, dryRun,
        policy: loadFleetBatchPolicy(), goals: [{ goal: 'Verify placement' }], kind: 'child-harness',
        remote: {
          leaseMs: 1000,
          async ready() { return true; },
          async run(target, goal) {
            dispatched.push(target);
            return { state: 'finished', envelope: { id: goal.id!, goal: goal.goal, lane: 'lane:g1', workerId: 'remote',
              state: 'done', summary: 'Completed', left: [] } };
          },
        },
        fleet: {
          async spawn() { local++; throw new Error('unexpected local spawn'); },
          async collect() { throw new Error('unexpected collect'); },
          async stop() { throw new Error('unexpected stop'); },
        } });
    };
    const alias = identify('192.0.2.7');
    strictEqual(alias.hqIdentity, 'hq');
    strictEqual(identify('192.0.2.19', 'control').hqIdentity, 'hq');
    const placed = await run(alias);
    deepStrictEqual(placed.plan.placement, { mode: 'placed', host: 'worker',
      reason: 'desk-os is the HQ host — placed on worker (census idle 1 · working 0)' });
    deepStrictEqual(placed.envelopes.map(e => e.state), ['done']);
    deepStrictEqual(dispatched, ['worker']);
    const other = await run(identify('192.0.2.19'), true);
    deepStrictEqual(other.plan.placement, { mode: 'local', host: 'desk-os' });
    delete ssh.control;
    const unknown = await run(identify('192.0.2.7'));
    deepStrictEqual(unknown.plan.placement, { mode: 'refused', reason: 'HQ identity unknown — refuse_local_on_hq requires a verified host' });
    deepStrictEqual(unknown.envelopes.map(e => e.state), ['refused']);
    deepStrictEqual([reads, local], [1, 0]);
    ctx.recorder.event('fleet.hq', { C1: alias.hqIdentity, E1: [other.plan.placement, unknown.plan.placement], U1: placed.plan.placement, reads, local });
    return { ok: true };
  },
}];
