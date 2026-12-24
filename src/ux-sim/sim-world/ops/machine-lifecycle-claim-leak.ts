import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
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
    // U1 gets its own isolated trip through the shipped entry before the other rows.
    const entryRoot = join(root, 'entry-proof');
    await machineSwitchesOn(entryRoot);
    let entryCalls = 0, entryFailure = 'no error';
    const entryDoors: MachineDoors = { ...doors, async provision() { entryCalls++; throw Error('injected failure'); }, escalate() {} };
    try { await machineLifecycle(entryRoot, host, { measuredAt: new Date(1).toISOString(), diskPercent: 96, outcome: 'ready' }, entryDoors); }
    catch (error) { entryFailure = String(error); }
    assert.equal(entryCalls, 1, `Injected provision door should be called once by machineLifecycle, but was called ${entryCalls} times.`);
    assert.match(entryFailure, /failed at provision/, `Injected provision should fail the real lifecycle at provision, but observed ${entryFailure}.`);
    const entryRows = readFileSync(join(entryRoot, 'machine-lifecycle', 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const entryOutcome = entryRows.find(r => r.step === 'provision')?.outcome;
    assert.equal(entryOutcome, 'error', `Real lifecycle should record an injected provision error, but outcome=${JSON.stringify(entryOutcome)}.`);
    for (const n of [1, 2]) {
      await assert.rejects(tick(n), /failed at provision/);
      assert.equal(existsSync(claim), false, `Failed provision should release its claim, but exists=${existsSync(claim)}.`);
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
    // C1: an oversized external error must be recorded as a useful, bounded message.
    const longError = 'failure-'.repeat(50);
    let injectedCalls = 0;
    doors.provision = async () => { injectedCalls++; throw Error(longError); };
    let longFailure = 'no error';
    try { await tick(4); } catch (error) { longFailure = String(error); }
    assert.match(longFailure, /failed at provision/, `Long-error tick should fail at provision, but observed ${longFailure}.`);
    rows = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const provisionRow = rows.filter(r => r.step === 'provision').at(-1);
    // U1: the injected door was called and the shipped entry's graph wrote the failure.
    assert.equal(injectedCalls, 1, `Injected provision door should be called once by machineLifecycle, but was called ${injectedCalls} times.`);
    assert.equal(provisionRow?.outcome, 'error', `Shipped lifecycle should record the injected provision failure, but outcome=${JSON.stringify(provisionRow?.outcome)}.`);
    const recorded = provisionRow?.error;
    assert.equal(recorded, longError.slice(0, 160), `Long provision error should be the first 160 characters, but got ${JSON.stringify(recorded)}.`);
    assert.equal(existsSync(claim), false, `Long-error claim should be released, but exists=${existsSync(claim)}.`);

    // E2: the real entry acquires the claim in another process; kill it while provision is in progress.
    const child = spawn(process.execPath, [fileURLToPath(new URL('./machine-lifecycle-claim-owner.ts', import.meta.url)), root], { stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = once(child, 'exit');
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Child should reach provision within 10 seconds, but it did not.')), 10_000);
        let output = '';
        child.stdout.on('data', chunk => { output += chunk; if (output.includes('CLAIM-HELD')) { clearTimeout(timer); resolve(); } });
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('exit', (code, signal) => { clearTimeout(timer); reject(Error(`Child should reach provision, but exited code=${code} signal=${signal}.`)); });
      });
      assert.equal(existsSync(claim), true, `Live owner should hold a pending claim, but exists=${existsSync(claim)}.`);
      child.kill('SIGKILL');
      const [code, signal] = await exited;
      assert.equal(signal, 'SIGKILL', `Claim owner should die by SIGKILL, but code=${code} signal=${signal}.`);
      assert.equal(existsSync(claim), true, `Dead owner should leave its pending claim, but exists=${existsSync(claim)}.`);
      const staleAt = new Date(Date.now() - 121_000);
      utimesSync(claim, staleAt, staleAt);
      const before = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const staleBefore = before.filter(r => r.outcome === 'stale-claim-removed').length;
      let retryFailure = 'no error';
      try { await tick(7); } catch (error) { retryFailure = String(error); }
      assert.match(retryFailure, /failed at provision/, `Tick after dead owner should fail at provision, but observed ${retryFailure}.`);
      rows = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const staleAfter = rows.filter(r => r.outcome === 'stale-claim-removed').length;
      assert.equal(staleAfter, staleBefore + 1, `Dead owner's stale claim should add one removal ledger row, but added ${staleAfter - staleBefore}.`);
      assert.equal(existsSync(claim), false, `Dead owner's stale claim and retry claim should be removed, but exists=${existsSync(claim)}.`);
    } finally {
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; }
    }
    ctx.recorder.event('machine-failure', { failures: 3, staleRemoved: true });
    return { ok: true };
  },
}];
