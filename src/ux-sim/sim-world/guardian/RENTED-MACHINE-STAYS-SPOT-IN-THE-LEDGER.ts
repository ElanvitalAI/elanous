// A machine rented by the hour stays a spot in the ledger while it is told to leave (12-28: six leaving machines read as fixed servers, because
// how they are billed stood only in the launcher's own list and that entry goes first). The cloud's answers here are the two providers' own shapes.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cloudHostInventory } from '../../../fleet/cloud-host-inventory.js';
import { runMachineReview } from '../../../guardian/machine-review.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { workerMarket } from '../../../kit/resource-facts/spot-fact.js';
import { reconcileClouds, writeHost, type HostWrite } from '../../../resource-ledger/host-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RENTED-MACHINE-STAYS-SPOT-IN-THE-LEDGER',
  title: 'The ledger says of every rented machine that the cloud may take it back, also while it leaves',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spot-ledger'), dir = join(root, 'loop-agents', 'guardian'), ledgerPath = join(root, 'ledger.jsonl'), policyFile = join(root, 'policy.json');
    mkdirSync(dir, { recursive: true });
    writeFileSync(ledgerPath, ''); writeFileSync(policyFile, '{"hosts":{}}'); // the launcher's entries are gone already
    const now = new Date(Date.UTC(2026, 11, 28, 17, 0)), schema = loadHostTagSchema();
    const add = (host: string, addTags: string[]) => assert.equal(writeHost({ op: 'add', host, kind: 'vm', by: 'GUARDIAN', reason: 'scene', health: 'ready', addTags }, { ledgerPath, now, schema }).result, 'applied');
    add('leaves-gcp', ['cloud:gcp', 'role:hand']); add('leaves-aws', ['cloud:aws', 'role:hand']); add('by-the-month', ['cloud:gcp', 'role:hand']);
    add('said-fixed', ['cloud:gcp', 'role:hand', 'billing:fixed']); add('off', ['cloud:gcp', 'role:hand']);
    const gcp = (name: string, model: string, status = 'RUNNING') => ({ id: `g-${name}`, name: `elanous-${name}`, status, scheduling: { provisioningModel: model } });
    const answers: Record<string, unknown> = {
      aws: { Reservations: [{ Instances: [{ InstanceId: 'i-1', State: { Name: 'running' }, InstanceLifecycle: 'spot', Tags: [{ Key: 'Name', Value: 'elanous-leaves-aws' }] }] }] },
      gcloud: [gcp('leaves-gcp', 'SPOT'), gcp('by-the-month', 'STANDARD'), gcp('said-fixed', 'SPOT'), gcp('off', 'STANDARD', 'TERMINATED'), gcp('new-one', 'SPOT')],
    };
    const facts = () => resourceFacts({ ledgerPath, policyFile, fresh: true, allowFallback: false, now });
    const market = (host: string) => workerMarket(facts().hosts.find(h => h.host === host)!);
    assert.equal(market('leaves-gcp'), 'fixed', 'the fault as it was: nothing in the ledger says spot');
    const round = () => reconcileClouds({ schema, now, apply: true, power: false, recentlyProposed: () => false, escalate: () => true,
      census: async () => { const c = await cloudHostInventory(async command => ({ status: 0, stdout: JSON.stringify(answers[command]) }), null, null);
        return { instances: c.hosts, measured: ['aws', 'gcp'], unavailable: [] }; },
      facts: () => ({ active: [...facts().hosts], retired: [] }), write: (w: HostWrite) => writeHost(w, { ledgerPath, now, schema }) });
    const first = await round();
    ctx.recorder.event('guardian.reconcile', { applied: first.applied.map(a => [a.host, a.kind, a.result]) });
    assert.deepEqual(['leaves-gcp', 'leaves-aws', 'new-one', 'by-the-month', 'said-fixed', 'off'].map(market), ['spot', 'spot', 'spot', 'fixed', 'fixed', 'fixed']);
    assert.deepEqual((await round()).applied, [], 'the second round has nothing left to write');

    // What it was for: an idle leaving spot is the spot graph's to give back, never a card about a fixed server.
    const at = (min: number) => new Date(+now - min * 60_000).toISOString();
    const idle = facts().hosts.map(h => ({ host: h.host, reachable: true, load1: 0.1, ncpu: 16, memAvailGb: 40 }));
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ kpiHistory: [], ticks: 1, machineReviewSamples: Object.fromEntries(idle.map(o => [o.host, [120, 110, 100, 90, 80, 70, 60, 50, 40, 30, 20, 10].map(min => ({ at: at(min), ...o, host: undefined }))])) }));
    const review = runMachineReview(root, now, idle, { facts: () => [...facts().hosts], events: () => [], waiting: () => ({}), write: () => ({ result: 'applied' }) as never, post: () => 1 });
    assert.deepEqual(review.state.rows.filter(r => r.host === 'leaves-gcp' || r.host === 'by-the-month').map(r => [r.host, r.cost]).sort(), [['by-the-month', 'fixed'], ['leaves-gcp', 'spot']]);
    return { ok: true };
  },
}];
