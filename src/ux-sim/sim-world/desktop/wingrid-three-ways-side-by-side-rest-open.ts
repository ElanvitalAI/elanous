import { simWorldScenarios as existing } from './wingrid-three-ways-side-by-side.js';
import { runThreeReversibly } from '../../../rtcu/reversible-computer.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-THREE-WAYS-SIDE-BY-SIDE-REST-OPEN', title: 'Three ways restored after stops and closed cards',
  async run(ctx) {
    const prior = await existing[0].run(ctx);
    if (!prior.ok) return prior;
    const ledgerPath = resourceLedgerPath(ctx.universeRoot);
    const host = writeHost({ op: 'add', host: `stop-${ctx.seed}`, health: 'ready', by: 'GUARDIAN', reason: 'simulation', kind: 'host', addTags: ['experiment:allowed', 'os:macos'] }, { ledgerPath });
    if (host.result !== 'applied') return simWorldFailure('Host registration failed', 'Host registration failed');
    const states = new Map(['1', '2', '3'].map(id => [id, 'suspended']));
    const switches: string[] = [], transfers: string[] = [], started: string[] = [];
    const controller = new AbortController();
    let entered = 0, ask = 0;
    const run: PrlRun = args => {
      const [verb, vm] = args;
      if (verb === 'status') return { status: 0, stdout: `VM ${vm} ${states.get(vm)}\n` };
      if (verb === 'snapshot-switch') { switches.push(vm); states.set(vm, 'suspended'); }
      if (verb === 'resume' || verb === 'start') { started.push(vm); states.set(vm, 'running'); }
      if (verb === 'suspend') states.set(vm, 'suspended');
      return { status: 0, stdout: '' };
    };
    const result = await runThreeReversibly({ kind: 'test', say: 'Tidy' }, { graph: 'sim', run: String(ctx.seed), node: 'stop' }, ['A', 'B', 'C'], {
      ledgerPath, prlRun: run, signal: controller.signal,
      policy: { selector: '', restoreTargetMs: 120000, riskyKinds: ['test'], reasonMaxChars: 200 },
      targets: ['1', '2', '3'].map(vm => ({ vm, snapshot: 'baseline' })),
      fits: () => 3 - [...states.values()].filter(state => state === 'running').length,
      async work(_target, _way, signal) {
        entered++;
        if (entered === 3) controller.abort();
        if (!signal?.aborted) await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
        return { ok: false, why: 'Stopped', file: null, facts: {} };
      },
      async ask() { ask++; return 0; },
      async bring(target, file) { transfers.push(`${target.vm}:${file}`); return file; },
      async report() {},
    });
    const observed = { started, switches: switches.sort(), states: [...states.values()], rows: result.rows.map(r => [r.way, r.ok, r.why]), ask, transfers, picked: result.picked, brought: result.brought, notBack: result.notBack };
    const expected = { started: ['1', '2', '3'], switches: ['1', '1', '2', '2', '3', '3'], states: ['suspended', 'suspended', 'suspended'], rows: [['A', false, 'Stopped'], ['B', false, 'Stopped'], ['C', false, 'Stopped']], ask: 0, transfers: [], picked: null, brought: null, notBack: [] };
    if (JSON.stringify(observed) !== JSON.stringify(expected)) return simWorldFailure(`Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`, 'Midway stop must restore every started copy');
    return { ok: true };
  },
}];
