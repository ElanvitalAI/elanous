import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { listWinClones } from './win-clones-cli.js';
import { registerWinOfficeCommands } from './win-office-cli.js';
import type { PrlRun } from '../land-graph/win-scenario-prlctl-transport.js';

const id = '12345678-1234-1234-1234-123456789abc';
test('office registers add once alongside the other member commands', () => {
  const program = new Command('elanous');
  registerWinOfficeCommands(program);
  const win = program.commands.find(command => command.name() === 'win')!;
  const office = win.commands.find(command => command.name() === 'office')!;
  expect(office.commands.map(command => command.name()).sort()).toEqual(['add', 'down', 'remove', 'replace', 'reset', 'run', 'status', 'up']);
});
test('the shipped win command lists all VMs without inferring unknown values or changing them', async () => {
  const calls: string[][] = [];
  const run: PrlRun = args => { calls.push(args); return { status: 0, stdout: JSON.stringify([{ name: 'personal', uuid: id }, { name: 'ours-looking', uuid: `{${id}}` }]) }; };
  const win = new Command('elanous').exitOverride();
  registerWinOfficeCommands(win, undefined, run);
  const output: string[] = [], original = console.log;
  console.log = value => { output.push(String(value)); };
  try { await win.parseAsync(['win', 'clones'], { from: 'user' }); } finally { console.log = original; }
  expect(JSON.parse(output[0]!)).toEqual([
    { name: 'personal', uuid: id, owner: 'not known', age: 'not known', diskUsage: 'not known' },
    { name: 'ours-looking', uuid: `{${id}}`, owner: 'not known', age: 'not known', diskUsage: 'not known' },
  ]);
  expect(calls).toEqual([['list', '-a', '-j']]);
});
test('sweep with explicit confirmation is accepted by the shipped win command', async () => {
  const win = new Command('elanous').exitOverride();
  registerWinOfficeCommands(win, undefined, () => ({ status: 0, stdout: '[]' }));
  await expect(win.parseAsync(['win', 'clones', '--sweep', '--yes'], { from: 'user' })).resolves.toBeDefined();
});
test('failed, timed out, malformed and empty replies are not an empty census', () => {
  for (const result of [
    { status: 1, stdout: '[]' }, { status: 0, stdout: '[]', timedOut: true },
    { status: 0, stdout: '' }, { status: 0, stdout: '[{}]' },
    { status: 0, stdout: JSON.stringify([{ name: 'broken', uuid: `{${id}` }]) },
    { status: 0, stdout: JSON.stringify([{ name: 'broken', uuid: `${id}}` }]) },
  ]) expect(() => listWinClones(() => result)).toThrow();
  expect(listWinClones(() => ({ status: 0, stdout: '[]' }))).toEqual([]);
});
