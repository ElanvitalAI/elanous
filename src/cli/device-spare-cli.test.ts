import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerDeviceCommands } from './device-cli.js';

test('device spare exposes host-initiated make and use commands', () => {
  const program = new Command();
  registerDeviceCommands(program);
  const device = program.commands.find((command) => command.name() === 'device');
  const spare = device?.commands.find((command) => command.name() === 'spare');
  expect(spare?.commands.map((command) => command.name())).toEqual(expect.arrayContaining(['make', 'use']));
});
