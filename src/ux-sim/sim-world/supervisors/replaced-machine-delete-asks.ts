// REPLACED-MACHINE-DELETE-ASKS · focused synthetic proof.
// A replacement must do real work after readiness and before the old machine can leave.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { machineLifecycle, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function world(root: string, work: boolean) {
  mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
  const did: string[] = [];
  await setOpsValue({ key: 'machine-lifecycle.yaml#replace_deletes', value: 1, by: 'DIRECTOR', why: 'synthetic yes' }, { stateRoot: root });
  // The replacement is already prepared and ready, but has not yet done work.
  // This is the retry state after a failed hand-over, not a second purchase.
  writeFileSync(join(root, 'machine-lifecycle/old.json'), JSON.stringify({ at: '', failures: 0, preparing: 'fresh' }));
  const doors: MachineDoors = {
    async provision() { throw Error('must not buy again'); },
    async join() {}, async verify() { return true; },
    live(host) { did.push('live ' + host); },
    withdraw() { did.push('drain'); }, busy: () => false,
    serving: () => true,
    async work(host) { did.push('work ' + host); return work; },
    retire() { did.push('retire'); }, async deleteDevice() { did.push('device'); },
    async terminate() { did.push('delete'); }, async reuse() {},
    escalate(text) { did.push('ask ' + text); },
  };
  const host = { host: 'old', paid: true, preemptible: true, paidApproved: true, hq: false,
    roles: ['gate'], health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger',
    registryHealth: 'ready', diskFreeMb: 120 * 1024 } as unknown as HostFact;
  return { did, state: () => JSON.parse(readFileSync(join(root, 'machine-lifecycle/old.json'), 'utf8')),
    async tick() { await machineLifecycle(root, host, { measuredAt: new Date(1000).toISOString(), outcome: 'ready', diskPercent: 60 }, doors); return [...did]; } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPLACED-MACHINE-DELETE-ASKS',
  title: 'The old machine stays until the replacement has done real work',
  async run(ctx) {
    try {
      const noWork = await world(join(ctx.universeRoot, 'no-work'), false);
      const blocked = await noWork.tick();
      assert.deepEqual(blocked, ['work fresh', 'ask drain: replacement fresh has not done real work — the old worker stays']);
      assert.equal(noWork.state().preparing, 'fresh');
      assert.equal(noWork.state().successor, undefined);

      const worked = await world(join(ctx.universeRoot, 'worked'), true);
      const released = await worked.tick();
      assert.deepEqual(released, ['work fresh', 'ask delete: fresh serves in its place — deleting old needs a yes']);
      assert.equal(worked.state().successor, undefined);
      ctx.recorder.event('replacement-delete-asks', { blocked, released });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
