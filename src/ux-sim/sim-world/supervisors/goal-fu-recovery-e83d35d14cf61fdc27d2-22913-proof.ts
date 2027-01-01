import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture } from './win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-E83D35D14CF61FDC27D2-22913-PROOF',
  title: 'win office up uses --clipboard-mode off to prepare and start 3 clones',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'clipboard-mode');
      const f = officeFixture(root, 'happy');
      const original = f.d.run;
      const states = new Map<string, { clipboard: string; view: string }>();
      const starts: string[] = [];
      f.d.run = (args, timeout) => {
        const [op, id] = args;
        if (op === 'set') {
          if (args.includes('--clipboard')) {
            f.calls.push(args);
            return { status: 1, stdout: '', stderr: 'Failed to configure the virtual machine: unrecognized option --clipboard' };
          }
          if (args.includes('--clipboard-mode') && args.includes('--startup-view')) {
            states.set(id!, {
              clipboard: args[args.indexOf('--clipboard-mode') + 1]!,
              view: args[args.indexOf('--startup-view') + 1]!,
            });
          }
        }
        if (op === 'list' && args[1] === '-i' && args[2] === '-j') {
          const state = states.get(args[3]!) ?? { clipboard: 'bidirectional', view: 'window' };
          return {
            status: 0,
            stdout: JSON.stringify([{
              'Miscellaneous Sharing': { 'Shared clipboard mode': state.clipboard },
              'Startup and Shutdown': { 'Startup view': state.view },
            }]),
          };
        }
        if (op === 'start') starts.push(id!);
        return original(args, timeout);
      };

      const program = new Command().exitOverride();
      registerWinOfficeCommands(program, async () => f.d);
      await program.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3'], { from: 'user' });

      const journal = JSON.parse(readFileSync(join(root, 'sim-carrier.json'), 'utf8')) as {
        readyCount: number;
        members: { name: string; phase: string; uuid?: string }[];
      };
      assert.equal(journal.readyCount, 3);
      assert.equal(journal.members.filter(m => m.phase === 'prepared').length, 3);
      assert.equal(starts.length, 3);
      const setCalls = f.calls.filter(a => a[0] === 'set' && a.includes('--startup-view'));
      assert.equal(setCalls.length, 3);
      for (const call of setCalls) {
        assert.ok(call.includes('--clipboard-mode'));
        assert.equal(call[call.indexOf('--clipboard-mode') + 1], 'off');
        assert.ok(!call.includes('--clipboard'));
      }

      // E1: Inputs outside the reported failure (e.g. non-isolated clone state) still fail closed before starting.
      const badRoot = join(ctx.universeRoot, 'clipboard-mode-bad');
      const bad = officeFixture(badRoot, 'happy');
      const badOriginal = bad.d.run;
      bad.d.run = (args, timeout) => args[0] === 'list' && args[1] === '-i' && args[2] === '-j'
        ? { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': 'bidirectional' }, 'Startup and Shutdown': { 'Startup view': 'headless' } }]) }
        : badOriginal(args, timeout);
      const badProgram = new Command().exitOverride();
      registerWinOfficeCommands(badProgram, async () => bad.d);
      await assert.rejects(
        badProgram.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3'], { from: 'user' }),
        /Clone isolation could not be verified/,
      );
      assert.equal(bad.calls.filter(a => a[0] === 'start').length, 0);

      ctx.recorder.event('clipboard-mode-off', { started: starts.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('clipboard-mode-contract', String(error));
    }
  },
}];
