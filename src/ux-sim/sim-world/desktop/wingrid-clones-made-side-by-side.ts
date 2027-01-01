import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture } from '../supervisors/win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-CLONES-MADE-SIDE-BY-SIDE',
  title: 'Windows office clone preparation overlaps',
  async run(ctx) {
    const f = officeFixture(join(ctx.universeRoot, 'overlap'), 'happy');
    f.d.freeGb = () => 5 * f.d.policy.per_vm_gb;
    let active = 0, peak = 0, release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    f.d.prepare = async () => {
      active++; peak = Math.max(peak, active);
      JSON.parse(readFileSync(f.journal, 'utf8'));
      if (active === 5) release();
      await gate;
      active--;
    };
    const program = new Command().exitOverride();
    registerWinOfficeCommands(program, async () => f.d);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        program.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '5'], { from: 'user' }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Expected five overlapping waits; timed out')), 2000); }),
      ]);
      const journal = JSON.parse(readFileSync(f.journal, 'utf8'));
      const snapshots = f.calls.filter(c => c[0] === 'snapshot').length;
      if (peak !== 5 || snapshots !== 5 || journal.members.filter((m: { phase: string }) => m.phase === 'prepared').length !== 5)
        throw Error(`Expected peak=5, snapshots=5, prepared=5; observed peak=${peak}, snapshots=${snapshots}, journal=${JSON.stringify(journal)}`);
      const failed = officeFixture(join(ctx.universeRoot, 'failure'), 'happy');
      failed.d.freeGb = () => 5 * failed.d.policy.per_vm_gb;
      const attempts: string[] = [];
      failed.d.prepare = async uuid => {
        const name = [...failed.ids].find(([, id]) => id === uuid)?.[0] ?? '';
        if (name.endsWith('-4') || name.endsWith('-4-retry')) { attempts.push(name); throw Error('Windows did not answer'); }
      };
      const program2 = new Command().exitOverride();
      registerWinOfficeCommands(program2, async () => failed.d);
      await program2.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '5'], { from: 'user' });
      const reduced = JSON.parse(readFileSync(failed.journal, 'utf8'));
      const prepared = reduced.members.filter((m: { phase: string }) => m.phase === 'prepared');
      const retired = reduced.members.filter((m: { phase: string }) => m.phase === 'retired');
      const snapCalls = failed.calls.filter(c => c[0] === 'snapshot');
      const deletes = failed.calls.filter(c => c[0] === 'delete');
      if (attempts.length !== 2 || reduced.readyCount !== 4 || prepared.length !== 4 || retired.length !== 2 ||
          snapCalls.length !== 4 || deletes.length !== 2 || !String(reduced.setupError).includes('Windows did not answer') ||
          prepared.some((m: { uuid: string }) => !snapCalls.some(c => c[1] === m.uuid) || deletes.some(c => c[1] === m.uuid)))
        throw Error(`Expected four snapshotted survivors and two failed attempts removed; observed ${JSON.stringify({ attempts, reduced, snapCalls, deletes })}`);
      const tooFew = officeFixture(join(ctx.universeRoot, 'below-minimum'), 'happy');
      tooFew.d.freeGb = () => 5 * tooFew.d.policy.per_vm_gb;
      tooFew.d.prepare = async uuid => {
        const name = [...tooFew.ids].find(([, id]) => id === uuid)?.[0] ?? '';
        if (/-[345](?:-retry)?$/.test(name)) throw Error('Windows did not answer');
      };
      const program3 = new Command().exitOverride();
      registerWinOfficeCommands(program3, async () => tooFew.d);
      let rejected = false;
      try { await program3.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '5'], { from: 'user' }); }
      catch { rejected = true; }
      const rolledBack = JSON.parse(readFileSync(tooFew.journal, 'utf8'));
      if (!rejected || rolledBack.readyCount !== 0 || rolledBack.members.some((m: { phase: string }) => m.phase !== 'retired') || tooFew.vms.size !== 2)
        throw Error(`Expected below-minimum refusal and complete cleanup; observed ${JSON.stringify({ rejected, rolledBack, vms: [...tooFew.vms] })}`);
      return { ok: true };
    } catch (error) {
      return simWorldFailure('office-overlap', String(error));
    } finally { if (timer) clearTimeout(timer); release(); }
  },
}];
