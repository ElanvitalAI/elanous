// Exercises comparison and restoration through the reversible computer.
import { tryThree } from '../../../rtcu/multi-os/try-three.js';
import { runThreeReversibly } from '../../../rtcu/reversible-computer.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { join } from 'node:path';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-THREE-WAYS-SIDE-BY-SIDE', title: 'Three ways compared side by side',
  async run(ctx) {
    let displayed = '';
    const result = await tryThree(['A', 'B', 'C'], {
      async start(way) { return { guest: way }; },
      async work(_guest, way) { return { ok: true, why: 'Ready', file: way, facts: { rows: 2, missing: NaN } }; },
      async ask(rows) { displayed = JSON.stringify(rows); return null; },
      async bring() { throw Error('No selection'); },
      async back() { return true; },
    });
    const expected = '[{"guest":"A","way":"A","ok":true,"why":"Ready; Unmeasured: missing","file":"A","facts":{"rows":2}},{"guest":"B","way":"B","ok":true,"why":"Ready; Unmeasured: missing","file":"B","facts":{"rows":2}},{"guest":"C","way":"C","ok":true,"why":"Ready; Unmeasured: missing","file":"C","facts":{"rows":2}}]';
    if (displayed !== expected) return simWorldFailure(`Expected ${expected}; observed ${displayed}`, 'Measurements must label unknown values');
    if (result.brought !== null || result.notBack.length !== 0) return simWorldFailure(`Expected no transfer and no failed restores; observed ${JSON.stringify(result)}`, 'Closed card must restore');
    const ledgerPath = resourceLedgerPath(ctx.universeRoot);
    const registered = writeHost({ op: 'add', host: `sim-${ctx.seed}`, health: 'ready', by: 'GUARDIAN', reason: 'simulation', kind: 'host', addTags: ['experiment:allowed', 'os:macos'] }, { ledgerPath });
    if (registered.result !== 'applied') return simWorldFailure(`Expected registered host; observed ${registered.why}`, 'Host setup failed');
    for (const slots of [3, 2]) {
      const states = new Map(['1', '2', '3'].map(id => [id, 'suspended']));
      const transfers: string[] = [];
      let peak = 0, reads = 0;
      const run: PrlRun = args => {
        const [verb, vm] = args;
        if (verb === 'status') return { status: 0, stdout: `VM ${vm} ${states.get(vm)}\n` };
        if (verb === 'snapshot-switch' || verb === 'suspend') states.set(vm, 'suspended');
        if (verb === 'resume' || verb === 'start') states.set(vm, 'running');
        peak = Math.max(peak, [...states.values()].filter(state => state === 'running').length);
        return { status: 0, stdout: '' };
      };
      const began = performance.now();
      const compared = await runThreeReversibly({ kind: 'test', say: 'Tidy' }, { graph: 'sim', run: String(ctx.seed), node: 'three' }, ['A', 'B', 'C'], {
        ledgerPath, prlRun: run, policy: { selector: '', restoreTargetMs: 120000, riskyKinds: ['test'], reasonMaxChars: 200 },
        targets: ['1', '2', '3'].map(vm => ({ vm, snapshot: 'baseline' })),
        fits() { reads++; return slots - [...states.values()].filter(state => state === 'running').length; },
        async work(target, way) {
          await new Promise(resolve => setTimeout(resolve, way === 'A' ? 1050 : 1000));
          return { ok: true, why: 'Ready', file: `${target.vm}.csv`, facts: { rows: 2 } };
        },
        async ask() { return 1; },
        async bring(target, file) { if (states.get(target.vm) !== 'running') throw Error('not running'); transfers.push(`${target.vm}:${file}`); return file; },
        async report() {},
      });
      const ms = performance.now() - began;
      const observed = { slots, peak, reads, ms, rows: compared.rows.map(row => row.way), transfers, restored: [...states.values()], notBack: compared.notBack };
      if (peak !== slots || reads < 3 || JSON.stringify(observed.rows) !== '["A","B","C"]' || JSON.stringify(transfers) !== '["2:2.csv"]' || compared.brought !== '2.csv' || JSON.stringify(observed.restored) !== '["suspended","suspended","suspended"]' || compared.notBack.length !== 0 || ms < (slots === 3 ? 1000 : 1950) || ms > (slots === 3 ? 1800 : 2900)) {
        return simWorldFailure(`Expected ${slots} concurrent slots, ordered A/B/C, only 2.csv transferred, all restored and ${slots === 3 ? '1000–1800' : '1950–2900'} ms; observed ${JSON.stringify(observed)}`, 'Concurrent comparison failed');
      }
    }
    // Exercise a failed VM resume and a closed card through the same snapshot transport.
    for (const failed of [true, false]) {
      const states = new Map(['1', '2', '3'].map(id => [id, 'suspended']));
      const switches: string[] = [], transfers: string[] = [];
      const run: PrlRun = args => {
        const [verb, vm] = args;
        if (verb === 'status') return { status: 0, stdout: `VM ${vm} ${states.get(vm)}\n` };
        if (verb === 'snapshot-switch') { switches.push(vm); states.set(vm, 'suspended'); }
        if (verb === 'resume' || verb === 'start') {
          if (failed && vm === '2') return { status: 1, stdout: '' };
          states.set(vm, 'running');
        }
        if (verb === 'suspend') states.set(vm, 'suspended');
        return { status: 0, stdout: '' };
      };
      const compared = await runThreeReversibly({ kind: 'test', say: 'Tidy' }, { graph: 'sim', run: String(ctx.seed), node: 'closed' }, ['A', 'B', 'C'], {
        ledgerPath, prlRun: run, policy: { selector: '', restoreTargetMs: 120000, riskyKinds: ['test'], reasonMaxChars: 200 },
        targets: ['1', '2', '3'].map(vm => ({ vm, snapshot: 'baseline' })),
        async work(target) { return { ok: true, why: 'Ready', file: `${target.vm}.csv`, facts: {} }; },
        async ask() { return null; },
        async bring(target, file) { transfers.push(`${target.vm}:${file}`); return file; },
        async report() {},
      });
      const observed = { rows: compared.rows.map(row => [row.way, row.ok]), switches: [...switches].sort(), states: [...states.values()], transfers, picked: compared.picked, brought: compared.brought, notBack: compared.notBack };
      const expected = failed
        ? { rows: [['A', true], ['B', false], ['C', true]], switches: ['1', '1', '2', '2', '3', '3'], states: ['suspended', 'suspended', 'suspended'], transfers: [], picked: null, brought: null, notBack: [] }
        : { rows: [['A', true], ['B', true], ['C', true]], switches: ['1', '1', '2', '2', '3', '3'], states: ['suspended', 'suspended', 'suspended'], transfers: [], picked: null, brought: null, notBack: [] };
      if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure(`Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`, failed ? 'Failed start must restore' : 'Closed card must restore without transfer');
    }
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
    return { ok: true };
  },
}];
