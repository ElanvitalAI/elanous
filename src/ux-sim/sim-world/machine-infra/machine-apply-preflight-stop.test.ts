import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { applyMachineSetupPlan, registerMachineSetupApplyCommand } from '../../../cli/machine-setup-apply.js';
import { buildMachineSetupPlan } from '../../../cli/machine-setup-plan.js';
import { simWorldScenarios } from './machine-apply-preflight-stop.js';
import type { SimWorldScenarioContext } from '../types.js';

test.failing('failed brew preflight prevents dependent brew execution', () => {
  const calls: string[] = [];
  const plan = buildMachineSetupPlan({ profile: 'default', platform: 'macos' });
  applyMachineSetupPlan({ plan, confirmed: true, run: (command, args) => {
    calls.push([command, ...args].join(' '));
    return { status: args[0] === '--version' ? 1 : 0 };
  } });
  expect(calls).toEqual(['brew --version']);
});

test.failing('successful tasks report individual progress as execution advances', async () => {
  const lines: string[] = [];
  const outputBefore: Record<string, string[]> = {};
  const cli = new Command();
  registerMachineSetupApplyCommand(cli, {
    run: (_command, args) => { outputBefore[args.join(' ')] = [...lines]; return { status: 0 }; },
    out: { log: value => { lines.push(value); } },
    err: { error: value => { lines.push(value); } }, setExitCode: () => {},
  });
  await cli.parseAsync(['--platform', 'macos', '--yes'], { from: 'user' });
  expect(outputBefore['install neovim']!.join('\n')).toContain('zsh');
  expect(outputBefore['install yazi']!.join('\n')).toContain('neovim');
});

test('records baseline preflight, progress and installed app evidence through apply', async () => {
  const events: Array<{ name: string; data: any }> = [];
  const outcome = await simWorldScenarios[0]!.run({
    recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
  } as unknown as SimWorldScenarioContext);
  expect(outcome).toEqual({ ok: true });
  expect(events[1]!.data.observed).toMatchObject({
    first: 'brew --version', tap: true, install: true, applied: true,
    preflightFailure: 'exit 1', progressBeforeSecondCommand: 0,
    ghostty: 'present', ghosttyInstall: false, exit: 1,
  });
  expect(events[1]!.data.target).toEqual({
    dependentBrewCommands: 0, stopNoticeLines: 1, perTaskProgress: true, ghostty: 'present',
  });
});
