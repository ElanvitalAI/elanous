import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerWinOfficeCommands } from './win-office-cli.js';
import { simCli } from '../ux-sim/in-process-cli.js';

test('CLI help starts without duplicate office commands', async () => {
  // Exercise real entrypoint registration; simCli isolates the spawned process.
  const result = await simCli(['--help'], { mode: 'spawn' });
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('Usage:');
  expect(result.stderr).not.toContain("cannot add command 'add'");
}, 30_000);

test('office registration can run twice without duplicating commands', () => {
  const program = new Command();
  registerWinOfficeCommands(program);
  registerWinOfficeCommands(program);
  const win = program.commands.find(command => command.name() === 'win');
  const office = win?.commands.find(command => command.name() === 'office');
  expect(office?.commands.filter(command => command.name() === 'add')).toHaveLength(1);
  expect(office?.commands.map(command => command.name())).toEqual(['remove', 'replace', 'run', 'reset', 'up', 'down', 'status', 'add']);
});

test('win office registers each member command exactly once', () => {
  const program = new Command();
  registerWinOfficeCommands(program);
  const office = program.commands.find(command => command.name() === 'win')?.commands.find(command => command.name() === 'office');
  expect(office).toBeDefined();
  for (const name of ['add', 'remove', 'replace', 'up', 'down', 'status', 'reset']) {
    expect(office!.commands.filter(command => command.name() === name)).toHaveLength(1);
  }
});

test('win clone run is registered at the shipped Windows command entry', () => {
  const program = new Command();
  registerWinOfficeCommands(program);
  const win = program.commands.find(command => command.name() === 'win');
  const office = win?.commands.find(command => command.name() === 'office');
  expect(office?.commands.filter(command => command.name() === 'add')).toHaveLength(1);
  expect(office?.commands.map(command => command.name())).toEqual(expect.arrayContaining(['up', 'down', 'status', 'add', 'remove', 'replace', 'reset']));
  const clone = win?.commands.find(command => command.name() === 'clone');
  const run = clone?.commands.find(command => command.name() === 'run');
  expect(run, 'expected win clone run to be registered; observed no run command').toBeDefined();
  expect(office?.commands.map(command => command.name()).sort()).toEqual(['add', 'down', 'remove', 'replace', 'reset', 'run', 'status', 'up']);
});

test('win office registers add once alongside member commands', () => {
  const program = new Command();
  registerWinOfficeCommands(program);
  const win = program.commands.find(command => command.name() === 'win');
  const office = win?.commands.find(command => command.name() === 'office');
  expect(office?.commands.filter(command => command.name() === 'add')).toHaveLength(1);
  expect(office?.commands.filter(command => command.name() === 'remove')).toHaveLength(1);
  expect(office?.commands.filter(command => command.name() === 'replace')).toHaveLength(1);
});
