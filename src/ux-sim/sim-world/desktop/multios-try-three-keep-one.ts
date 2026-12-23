// Fake devices only: exercise the reversible caller through the selection and rollback boundaries.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { runThreeReversibly } from '../../../rtcu/reversible-computer.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MULTIOS-TRY-THREE-KEEP-ONE', title: 'Try three ways and keep one',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'three-'));
    const ledgerPath = resourceLedgerPath(root);
    const host = `sim-${ctx.seed}`;
    const registered = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'simulation', kind: 'host', addTags: ['experiment:allowed', 'os:macos'] }, { ledgerPath });
    if (registered.result !== 'applied') return simWorldFailure(registered.why, 'Could not set up fake host');
    const ways = ['Fill blanks', 'Remove blanks', 'Keep blanks'];
    const ids = ways.map((_, i) => String(i + 1));
    async function exercise(choice: number | null, failing: boolean, failRestore = false) {
      const switches = new Map<string, number>();
      const states = new Map(ids.map(id => [id, 'suspended']));
      const log: string[] = [];
      const run: PrlRun = args => {
        const [verb, vm] = args;
        log.push(`${verb}:${vm}`);
        if (verb === 'status') return { status: 0, stdout: `VM x exist ${states.get(vm)}\n` };
        if (verb === 'snapshot-switch') {
          const count = (switches.get(vm) ?? 0) + 1;
          switches.set(vm, count);
          if (failRestore && vm === ids[1] && count === 2) return { status: 1, stdout: '' };
        }
        if (verb === 'snapshot-switch' || verb === 'suspend') states.set(vm, 'suspended');
        if (verb === 'resume' || verb === 'start') states.set(vm, 'running');
        return { status: 0, stdout: '' };
      };
      const transferred: string[] = [];
      let seen = '';
      let reported = '';
      const result = await runThreeReversibly({ kind: 'test', say: 'Tidy the table' }, { graph: 'sim', run: String(ctx.seed), node: 'three' }, ways, {
        ledgerPath, prlRun: run,
        policy: { selector: '', restoreTargetMs: 120000, riskyKinds: ['test'], reasonMaxChars: 200 },
        targets: ids.map(vm => ({ vm, snapshot: 'baseline' })),
        async work(target, way) {
          log.push(`work:${target.vm}`);
          if (failing && way === ways[1]) throw new Error('failed');
          const table = way === ways[0] ? [[1, 0], [2, 3]] : way === ways[1] ? [[2, 3]] : [[1, null], [2, 3]];
          return { ok: true, why: 'Ready', file: `${target.vm}.csv`, facts: { rows: table.length, emptyCells: table.flat().filter(x => x === null).length, wrongSums: 0 } };
        },
        async ask(rows) { log.push('ask'); seen = JSON.stringify(rows); return choice; },
        async bring(target, file) { log.push(`bring:${target.vm}`); if (states.get(target.vm) !== 'running') throw new Error('Not running'); transferred.push(file); return file; },
        async report(card) { reported = JSON.stringify(card); },
      });
      return { result, states, log, transferred, seen, reported };
    }
    const good = await exercise(1, false);
    const closed = await exercise(null, false);
    const failed = await exercise(null, true);
    const restoreFailed = await exercise(null, false, true);
    const expectedRows = [
      { guest: '1', way: 'Fill blanks', ok: true, why: 'Ready', file: '1.csv', facts: { rows: 2, emptyCells: 0, wrongSums: 0 } },
      { guest: '2', way: 'Remove blanks', ok: true, why: 'Ready', file: '2.csv', facts: { rows: 1, emptyCells: 0, wrongSums: 0 } },
      { guest: '3', way: 'Keep blanks', ok: true, why: 'Ready', file: '3.csv', facts: { rows: 2, emptyCells: 1, wrongSums: 0 } },
    ];
    const check = JSON.stringify(good.result.rows) === JSON.stringify(expectedRows)
      && good.seen === JSON.stringify(expectedRows) && good.result.picked === 1 && good.result.brought === '2.csv'
      && JSON.stringify(good.transferred) === '["2.csv"]' && good.result.notBack.length === 0
      && ids.every(id => good.states.get(id) === 'suspended' && good.log.filter(x => x === `snapshot-switch:${id}`).length === 2)
      && good.log.indexOf('work:3') < good.log.indexOf('ask') && good.log.indexOf('ask') < good.log.indexOf('bring:2')
      && good.log.lastIndexOf('snapshot-switch:1') > good.log.indexOf('bring:2')
      && good.log.lastIndexOf('snapshot-switch:2') > good.log.indexOf('bring:2')
      && good.log.lastIndexOf('snapshot-switch:3') > good.log.indexOf('bring:2')
      && closed.transferred.length === 0 && closed.result.notBack.length === 0 && ids.every(id => closed.states.get(id) === 'suspended')
      && failed.result.rows[1].ok === false && failed.result.rows[1].way === 'Remove blanks' && failed.result.rows.filter(r => r.ok).length === 2
      && failed.seen.includes('Remove blanks') && failed.result.notBack.length === 0 && good.reported.includes('notBack')
      && JSON.stringify(restoreFailed.result.notBack) === '["2"]' && restoreFailed.reported.includes('"notBack":["2"]');
    ctx.recorder.event('three.result', { picked: good.result.picked, transferred: good.transferred.length, restored: 3 - good.result.notBack.length });
    if (!check) return simWorldFailure(JSON.stringify({ good, closed, failed }), 'Three-way result or cleanup was not verified');
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
    return { ok: true };
  },
}];
