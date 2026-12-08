import { Command } from 'commander';
import { applyMachineSetupPlan, registerMachineSetupApplyCommand } from '../../../cli/machine-setup-apply.js';
import { buildMachineSetupPlan } from '../../../cli/machine-setup-plan.js';
import type { SimWorldScenario } from '../types.js';

// Baseline: origin/main 44efc66642a126ac9226d8d3d84be1d6cab9daee.
// `bun test src/ux-sim/sim-world/machine-infra/machine-apply-preflight-stop.test.ts`
// before evidence-scene conversion: exit 1, 0 pass, 1 fail; the literal
// `expect(calls).toEqual(['brew --version'])` received 18 additional brew installs.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-APPLY-PREFLIGHT-STOP',
  title: 'Failed brew preflight prevents dependent brew execution',
  async run({ recorder }) {
    const capture = { kind: 'machine-capture', platform: 'darwin', packages: {
      formulaeStatus: 'captured', casksStatus: 'captured', tapsStatus: 'captured',
      formulae: [], casks: [{ name: 'ghostty' }], taps: ['alpha/tools'],
    } };
    const plan = buildMachineSetupPlan({ profile: 'default', platform: 'macos', capture });
    const calls: string[] = [];
    const result = applyMachineSetupPlan({ plan, confirmed: true, run: (command, args) => {
      calls.push([command, ...args].join(' '));
      return { status: args[0] === '--version' ? 1 : 0 };
    } });
    const lines: string[] = [];
    const snapshots: number[] = [];
    const cliCalls: string[] = [];
    let exit = 0;
    const cli = new Command();
    registerMachineSetupApplyCommand(cli, {
      run: (command, args) => { cliCalls.push([command, ...args].join(' ')); snapshots.push(lines.length); return { status: args[0] === '--version' ? 1 : 0 }; },
      out: { log: value => lines.push(value) }, err: { error: value => lines.push(value) },
      setExitCode: code => { exit = code; },
    });
    await cli.parseAsync(['--platform', 'macos', '--yes'], { from: 'user' });
    const present = plan.packages.find(item => item.name === 'ghostty')?.presence;
    const observed = {
      first: calls[0], tap: calls.includes('brew tap alpha/tools'), install: calls.includes('brew install zsh'),
      ghostty: present, ghosttyInstall: calls.includes('brew install --cask ghostty'),
      applied: result.applied, preflightFailure: result.failures.find(f => f.operation === 'brew-preflight')?.reason,
      cliFirst: cliCalls[0], cliInstall: cliCalls.includes('brew install zsh'), exit,
      progressBeforeSecondCommand: snapshots[1], output: lines,
    };
    recorder.event('machine-apply-commands', { calls, result, cliCalls, lines, snapshots });
    recorder.event('machine-apply-baseline', { observed, target: {
      dependentBrewCommands: 0, stopNoticeLines: 1, perTaskProgress: true, ghostty: 'present',
    } });
    const expected = {
      first: 'brew --version', tap: true, install: true, ghostty: 'present', ghosttyInstall: false,
      applied: true, preflightFailure: 'exit 1', cliFirst: 'brew --version', cliInstall: true,
      exit: 1, progressBeforeSecondCommand: 0,
      output: [
        'machine setup apply · macos · attempted 19 · succeeded 18 · failures 1 · manual 4',
        'brew-preflight (Homebrew): exit 1',
      ],
    };
    if (JSON.stringify(observed) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'baseline changed', diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
    }
    return { ok: true };
  },
}];
