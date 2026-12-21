import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { runReversibly } from '../../../rtcu/reversible-computer.js';
import { simWorldScenarios as desktop } from '../desktop/goal-rtcu-reversible-computer-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-REVERSIBLE-COMPUTER',
  title: 'Risky desktop work restores the VM snapshot and leaves the PC untouched',
  async run(ctx) {
    // Keep the contract's success, confirmation, unreachable VM and void-receipt checks in one place.
    const proof = desktop.find(s => s.id === 'GOAL-RTCU-REVERSIBLE-COMPUTER-PROOF')!;
    const outcome = await proof.run(ctx);
    if (!outcome.ok) return outcome;

    // Independently observe a partial write followed by a thrown error. Only snapshot-switch
    // can restore the guest. Start dirty so skipping the initial switch is observable too.
    const root = mkdtempSync(join(ctx.universeRoot, 'rollback-'));
    const ledgerPath = resourceLedgerPath(root);
    const host = `sim-lab-${ctx.seed}`;
    const reg = writeHost({ op: 'add', host, kind: 'host', health: 'ready', by: 'GUARDIAN',
      reason: 'snapshot test', addTags: ['experiment:allowed'] }, { ledgerPath });
    if (reg.result !== 'applied') return simWorldFailure(reg.why, 'VM registration failed');
    const guest = join(root, 'guest.cfg');
    writeFileSync(guest, 'stale');
    let state = 'suspended';
    const trace: string[] = [];
    let failedAt = 0;
    const card = await runReversibly({ kind: 'config-change', say: 'Change the app settings' },
      { graph: 'ops', run: 'partial-write', node: 'settings' }, {
        ledgerPath,
        vmTargetFor: h => h.host === host ? { vm: 'guest', snapshot: '{baseline}' } : null,
        prlRun(args) {
          switch (args.join(' ')) {
            case 'status guest': return { status: 0, stdout: `VM guest exist ${state}\n` };
            case 'snapshot-switch guest --id {baseline}':
              trace.push(readFileSync(guest, 'utf8'));
              writeFileSync(guest, 'original');
              state = 'suspended';
              break;
            case 'resume guest': state = 'running'; break;
            default: return { status: 1, stdout: '' };
          }
          return { status: 0, stdout: '' };
        },
        async runInVm({ target }) {
          if (target.host !== host || target.vm !== 'guest') throw new Error('Wrong target');
          trace.push(state, readFileSync(guest, 'utf8'));
          writeFileSync(guest, 'partial');
          failedAt = performance.now();
          throw new Error('Settings rejected');
        },
      });
    const elapsedMs = performance.now() - failedAt;
    trace.push(state, readFileSync(guest, 'utf8'));
    ctx.recorder.event('rtcu.reversible.partial-write', { trace, elapsedMs, status: card.status });
    if (trace.join('/') !== 'stale/running/original/partial/suspended/original'
      || card.status !== 'rolled-back' || !card.result.includes('Settings rejected')
      || card.receipt || card.realPc.touched || card.realPc.apply !== 'not-offered'
      || !card.restore?.ok || !card.restore.withinTarget || card.restore.ms > 5000 || elapsedMs > 5000) {
      return simWorldFailure(JSON.stringify({ trace, elapsedMs, card }), 'Expected clean rollback within five seconds');
    }
    return { ok: true };
  },
}];
