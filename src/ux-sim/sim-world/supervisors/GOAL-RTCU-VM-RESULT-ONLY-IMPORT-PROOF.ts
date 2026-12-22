import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importReversibleResult } from '../../../rtcu/reversible-run.js';
import { runReversibly } from '../../../rtcu/reversible-computer.js';
import { importVmResult, type VmResultDiff } from '../../../rtcu/vm-result-import.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-VM-RESULT-ONLY-IMPORT-PROOF',
  title: 'Import one selected VM file or config diff; leave every other PC target untouched',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'result-import-'));
    try {
      const ledgerPath = resourceLedgerPath(root);
      const registered = writeHost({ op: 'add', host: `sim-vm-${ctx.seed}`, health: 'ready', by: 'GUARDIAN',
        reason: 'result import proof', kind: 'host', addTags: ['experiment:allowed'] }, { ledgerPath });
      if (registered.result !== 'applied') return simWorldFailure(registered.why, 'VM registration failed');
      const diffs: VmResultDiff[] = [
        { id: 'report', kind: 'file', target: 'report', before: 'draft', after: 'finished report' },
        { id: 'theme', kind: 'config', target: 'settings', before: '{"theme":"light"}', after: '{"theme":"dark"}' },
      ];
      const targets = diffs.map(d => ({ id: d.target, kind: d.kind, path: join(root, d.target) }));
      const bindings = join(root, 'bindings.json');
      writeFileSync(bindings, JSON.stringify(targets));
      const untouched = join(root, 'unrelated');
      writeFileSync(untouched, 'personal state');
      let state = 'suspended';
      const card = await runReversibly({ kind: 'config-change', say: 'Prepare a report and theme change' },
        { graph: 'result-import', run: `seed-${ctx.seed}`, node: 'vm' }, {
          ledgerPath, vmTargetFor: () => ({ vm: 'synthetic-guest', snapshot: 'clean' }),
          prlRun: args => {
            if (args[0] === 'resume') state = 'running';
            if (args[0] === 'suspend' || args[0] === 'snapshot-switch') state = 'suspended';
            return { status: 0, stdout: args[0] === 'status' ? `VM x exist ${state}\n` : '' };
          },
          runInVm: async () => ({ ok: true, reason: 'Prepared two diffs', receipt: { what: 'VM result', diffs } }),
        });
      if (card.status !== 'done' || card.receipt?.diffs?.length !== 2) return simWorldFailure(JSON.stringify(card), 'VM did not return reviewed diffs');
      for (const selected of diffs) {
        for (const d of diffs) writeFileSync(join(root, d.target), d.before);
        const waiting = await importVmResult(card, { confirmed: false, diffId: selected.id }, targets);
        const failed = await importVmResult({ ...card, status: 'rolled-back' }, { confirmed: true, diffId: selected.id }, targets);
        const missing = await importVmResult(card, { confirmed: true, diffId: 'missing' }, targets);
        if (waiting.applied || failed.applied || missing.applied || diffs.some(d => readFileSync(join(root, d.target), 'utf8') !== d.before)) {
          return simWorldFailure(JSON.stringify({ waiting, failed, missing }), 'Unconfirmed or invalid import touched the PC');
        }
        const applied = await importReversibleResult(JSON.stringify(card), bindings, selected.id, true);
        const changed = diffs.filter(d => readFileSync(join(root, d.target), 'utf8') !== d.before);
        if (!applied.applied || !('diffId' in applied) || applied.diffId !== selected.id || changed.length !== 1 || changed[0]?.id !== selected.id
          || readFileSync(join(root, selected.target), 'utf8') !== selected.after || readFileSync(untouched, 'utf8') !== 'personal state') {
          return simWorldFailure(JSON.stringify({ applied, changed }), 'Expected exactly one selected diff and zero unrelated changes');
        }
        const replay = await importVmResult(card, { confirmed: true, diffId: selected.id }, targets);
        if (replay.applied) return simWorldFailure(JSON.stringify(replay), 'Stale diff was replayed');
        ctx.recorder.event('rtcu.vm-result.import', { selected: selected.id, applied: changed.length, unrelated: 0, receipt: card.receipt.what });
      }
      const selection = { confirmed: true, diffId: 'report' };
      writeFileSync(targets[0]!.path, 'local edit');
      const conflict = await importVmResult(card, selection, targets);
      const unbound = await importVmResult(card, selection, []);
      const duplicate = await importVmResult(card, selection, [...targets, targets[0]!]);
      const malformed = await importVmResult({ ...card, receipt: { what: 'duplicate', diffs: [diffs[0]!, diffs[0]!] } }, selection, targets);
      if ([conflict, unbound, duplicate, malformed].some(r => r.applied) || readFileSync(targets[0]!.path, 'utf8') !== 'local edit') {
        return simWorldFailure(JSON.stringify({ conflict, unbound, duplicate, malformed }), 'Unsafe import was accepted');
      }
      rmSync(targets[0]!.path);
      symlinkSync(untouched, targets[0]!.path);
      const linked = await importVmResult(card, selection, targets);
      if (linked.applied || readFileSync(untouched, 'utf8') !== 'personal state') return simWorldFailure(JSON.stringify(linked), 'Symlink target changed');
      // proc-lifecycle/setsid, double-fork, sync-busy, reaper, windows, inherited-fd: n/a; no child process is launched.
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
