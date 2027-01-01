import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture } from './win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-F3CE6665EC32310A6A67506B-PROOF',
  title: 'Office add refuses unknown or insufficient memory',
  async run(ctx) {
    const f = officeFixture(join(ctx.universeRoot, 'office'), 'happy');
    const invoke = async (action: string) => {
      const p = new Command().exitOverride();
      registerWinOfficeCommands(p, async () => f.d);
      await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
    };
    await invoke('up');
    const journal = readFileSync(f.journal, 'utf8');
    const vms = JSON.stringify([...f.vms]);
    const ids = JSON.stringify([...f.ids]);
    const results = [];
    for (const [label, free] of [['zero', 0], ['unknown', NaN], ['insufficient', f.d.policy.per_vm_gb - 0.01]] as const) {
      f.calls.length = 0;
      f.d.freeGb = () => free;
      let error = '';
      try { await invoke('add'); } catch (e) { error = String(e); }
      results.push({ label, refused: error.includes('Insufficient or unknown carrier free RAM'), untouched: f.calls.length === 0 && journal === readFileSync(f.journal, 'utf8') && vms === JSON.stringify([...f.vms]) && ids === JSON.stringify([...f.ids]) });
    }
    ctx.recorder.event('add-memory-refusal', { results });
    return results.every(r => r.refused && r.untouched) ? { ok: true } : simWorldFailure('add-memory-refusal', JSON.stringify(results));
  },
}];
