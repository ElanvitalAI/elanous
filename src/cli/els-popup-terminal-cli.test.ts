import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerPopupTerminalCommands } from './els-popup-terminal-cli.js';

test('popup terminal commands have a standalone registrar and preserve input options', () => {
  const side = new Command('side');
  registerPopupTerminalCommands(side, { emit: () => {}, hitlTimeoutMs: 60_000 });
  const term = side.commands.find(command => command.name() === 'term');
  expect(term).toBeDefined();
  expect(term?.commands.map(command => command.name())).toEqual(['open', 'send', 'keys', 'read', 'close', 'owner-stdio']);
  expect(term?.commands.find(command => command.name() === 'open')?.options.map(option => option.long)).toEqual(['--host', '--cwd']);
  expect(term?.commands.find(command => command.name() === 'send')?.options.map(option => option.long)).toEqual(['--no-enter']);
  expect(term?.commands.find(command => command.name() === 'read')?.options.map(option => option.long)).toEqual(['--lines']);
  expect(term?.helpInformation()).not.toContain('owner-stdio');
});
