import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerPopupTerminalCommands } from './els-popup-terminal-cli.js';
import { createFederation } from '../els/federation.js';
import type { ElsRequest } from '../els/protocol.js';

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

test('CLI forwards an addressed popup request through federation', async () => {
  const requests: ElsRequest[] = [];
  const fed = createFederation({
    localHost: 'test-host', registry: { hosts: [], rejected: [] },
    fetchJson: async () => { throw new Error('unexpected remote request'); },
    askLocal: async request => { requests.push(request); return { exitCode: 0, message: 'ok' }; },
  });
  const side = new Command('side');
  const results: unknown[] = [];
  registerPopupTerminalCommands(side, { emit: result => results.push(result), hitlTimeoutMs: 60_000, federation: () => fed });
  await side.parseAsync(['term', 'keys', 'test-host:w1/t1/p1234', 'left'], { from: 'user' });
  expect(requests).toEqual([{ op: 'popup-terminal', action: 'keys', pane: 'test-host:w1/t1/p1234', keys: ['left'] }]);
  expect(results).toEqual([{ exitCode: 0, message: 'ok' }]);
});
