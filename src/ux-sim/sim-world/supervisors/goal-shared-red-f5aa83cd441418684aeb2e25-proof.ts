import { strict as assert } from 'node:assert';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-F5AA83CD441418684AEB2E25-PROOF',
  title: 'Windows clone run registration at shipped entry',
  async run(ctx) {
    const program = new Command('elanous');
    registerWinOfficeCommands(program);
    const win = program.commands.find(c => c.name() === 'win');
    const clone = win?.commands.find(c => c.name() === 'clone');
    assert.equal(clone?.commands.filter(c => c.name() === 'run').length, 1, 'win clone run must be registered once');
    assert.deepEqual(win?.commands.find(c => c.name() === 'office')?.commands.map(c => c.name()).sort(),
      ['add', 'down', 'remove', 'replace', 'reset', 'status', 'up']);
    ctx.recorder.event('windows.command.registration', { cloneRun: true, officeCommands: 7 });
    return { ok: true };
  },
}];
