import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-WSL-PRESENCE-BUN-EXIT-CODE',
  title: 'Unreadable WSL services do not request administrator approval',
  async run(ctx) {
    for (const [name, code] of [['access-denied', 5], ['no-sc-exe', null]] as const) {
      let approvals = 0;
      const output: string[] = [];
      const program = new Command().exitOverride();
      const home = join(ctx.universeRoot, name);
      registerDoctorCommand(program, {
        platform: 'win32', home, env: { ProgramFiles: join(home, 'Program Files'), LOCALAPPDATA: join(home, 'Local') },
        windowsHost: {
          upgradePending: () => false, mode: () => 'native',
          runKit: async () => { approvals++; return { ok: false, restartPending: false, declined: true }; },
        } as never,
        queryWslService: async () => code,
        out: { log: value => { output.push(value); } }, setExitCode: () => {},
      });
      await program.parseAsync(['doctor', '--wsl', '--yes', '--json'], { from: 'user' });
      assert.equal(approvals, 0, `${name}: administrator approval requests`);
      assert.equal(JSON.parse(output.at(-1)!).reason, 'presence-unknown', `${name}: presence remains unknown`);
    }
    return { ok: true };
  },
}];
