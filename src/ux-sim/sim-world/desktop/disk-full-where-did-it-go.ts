import { Command } from 'commander';
import { registerWinDoCommands } from '../../../cli/win-do-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DISK-FULL-WHERE-DID-IT-GO',
  title: 'Review disk use and recycle selected files safely',
  async run(ctx) {
    const out: string[] = [], errors: string[] = [];
    const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
    try {
      console.log = (...values) => out.push(values.join(' '));
      console.error = (...values) => errors.push(values.join(' '));
      const program = new Command();
      registerWinDoCommands(program, { root: process.cwd() });
      await program.parseAsync(['node', 'eln', 'win', 'do']);
      const observed = out.join('\n');
      for (const name of ['disk.look', 'files.to-bin']) {
        if (!observed.includes(name)) return { ok: false, diff: `expected shipped action ${name}; observed ${JSON.stringify({ out, errors })}` };
      }
      ctx.recorder.event('disk.actions.discovered', { actions: ['disk.look', 'files.to-bin'] });
      return { ok: false, diff: 'expected a real disk look and three reversible recycle operations; observed only action discovery' };
    } catch (error) {
      return { ok: false, diff: `expected shipped Windows actions to be discoverable; observed ${String(error)}` };
    } finally {
      console.log = oldLog;
      console.error = oldError;
      process.exitCode = oldExit;
    }
  },
}];
