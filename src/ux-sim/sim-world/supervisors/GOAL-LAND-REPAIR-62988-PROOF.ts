import assert from 'node:assert/strict';
import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture } from './win-virtual-office-clones.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62988-PROOF', title: 'Office isolation survives a clone retry',
  async run(ctx) {
    const f = officeFixture(join(ctx.universeRoot, 'office'), 'happy');
    // The registry is outside the clone lifecycle under test; keep it local to this simulated carrier.
    f.d.register = () => {};
    const run = f.d.run;
    let failFirstRead = true;
    f.d.run = (args, timeout) => {
      if (failFirstRead && args[0] === 'list' && args[1] === '-i' && args[2] === '-j') {
        failFirstRead = false;
        return { status: 0, stdout: '[]' };
      }
      return run(args, timeout);
    };
    const program = new Command().exitOverride();
    registerWinOfficeCommands(program, async () => f.d);
    await program.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3'], { from: 'user' });
    const journal = JSON.parse(readFileSync(f.journal, 'utf8'));
    assert.equal(failFirstRead, false);
    assert.equal(journal.readyCount, 3);
    assert.equal(journal.members.filter((m: { phase: string }) => m.phase === 'retired').length, 1);
    assert.equal(journal.members.filter((m: { phase: string }) => m.phase === 'prepared').length, 3);
    const starts = f.calls.filter(args => args[0] === 'start');
    assert.equal(starts.length, 3);
    for (const start of starts) {
      const before = f.calls.slice(0, f.calls.indexOf(start));
      assert(before.some(a => JSON.stringify(a) === JSON.stringify(['set', start[1], '--shf-host-defined', 'off', '--shf-host', 'off'])));
      assert(before.some(a => a[0] === 'list' && a[1] === '-i' && a[2] === '-j' && a[3] === start[1]));
    }
    ctx.recorder.event('office.retry-isolation', { started: starts.length, retired: 1, ready: journal.readyCount });
    return { ok: true };
  },
}];
