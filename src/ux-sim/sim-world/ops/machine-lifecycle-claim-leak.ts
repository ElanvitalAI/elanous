import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { machineLifecycle, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { machineSwitchesOn } from './machine-switches.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-LIFECYCLE-CLAIM-LEAK',
  title: 'Machine lifecycle failure releases claims and reports errors',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, 'machine-lifecycle');
    const claim = join(dir, 'worker.json.pending');
    const host = { host: 'worker', paid: true, preemptible: false, paidApproved: true, hq: false, roles: [],
      health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' } as unknown as HostFact;
    await machineSwitchesOn(root);
    const calls: string[] = [];
    const doors: MachineDoors = {
      async provision() { calls.push('provision'); throw Error('Tailnet HTTP 401'); },
      async join() {}, async verify() { return true; }, live() {}, withdraw() {}, busy() { return false; },
      retire() {}, async deleteDevice() {}, async terminate() {}, async reuse() {},
      escalate(message) { calls.push(message); },
    };
    const tick = (n: number) => machineLifecycle(root, host, { measuredAt: new Date(n).toISOString(), diskPercent: 96, outcome: 'ready' }, doors);
    for (const n of [1, 2]) {
      await assert.rejects(tick(n), /failed at provision/);
      assert.equal(existsSync(claim), false, 'failed run released its claim');
    }
    assert.deepEqual(calls, ['provision', 'provision: Tailnet HTTP 401', 'provision', 'provision: Tailnet HTTP 401']);
    let rows = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.filter(r => r.step === 'provision').map(r => r.error), ['Tailnet HTTP 401', 'Tailnet HTTP 401']);
    assert.deepEqual(rows.filter(r => r.step === 'decide').map(r => r.outcome), ['replace', 'replace']);

    mkdirSync(dir, { recursive: true });
    writeFileSync(claim, 'dead process');
    const past = new Date(Date.now() - 121_000);
    utimesSync(claim, past, past);
    await assert.rejects(tick(3), /failed at provision/);
    assert.equal(existsSync(claim), false, 'stale and newly acquired claims released');
    rows = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.filter(r => r.outcome === 'stale-claim-removed').length, 1);
    assert.equal(calls[5], 'provision: Tailnet HTTP 401');
    ctx.recorder.event('machine-failure', { failures: 3, staleRemoved: true });
    return { ok: true };
  },
}];
