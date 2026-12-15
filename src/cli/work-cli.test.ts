import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { cliWorkerSocketRequest, registerWorkCommands } from './work-cli.js';

test('CLI-WORKER-SOCKET-COMMANDS: work workers flags become one els cli-worker request', () => {
  expect(cliWorkerSocketRequest('p-cli', { send: 'do the work' })).toEqual({ op: 'cli-worker', action: 'send', pane: 'p-cli', text: 'do the work' });
  expect(cliWorkerSocketRequest('p-cli', { steer: 'use the other file' })).toEqual({ op: 'cli-worker', action: 'steer', pane: 'p-cli', text: 'use the other file' });
  expect(cliWorkerSocketRequest('p-cli', { answer: 'allow' })).toEqual({ op: 'cli-worker', action: 'answer', pane: 'p-cli', allow: true });
  expect(cliWorkerSocketRequest('p-cli', { answer: 'deny' })).toEqual({ op: 'cli-worker', action: 'answer', pane: 'p-cli', allow: false });
});

test('CLI-WORKER-SOCKET-COMMANDS: work workers refuses an ambiguous or incomplete command before any socket call', () => {
  expect(cliWorkerSocketRequest('p-cli', {})).toBe('give exactly one of --send <text> · --steer <text> · --answer allow|deny');
  expect(cliWorkerSocketRequest('p-cli', { send: 'a', steer: 'b' })).toBe('give exactly one of --send <text> · --steer <text> · --answer allow|deny');
  expect(cliWorkerSocketRequest(undefined, { send: 'a' })).toBe('a CLI worker pane is required (the pane `els new` with cli answered)');
  expect(cliWorkerSocketRequest('p-cli', { answer: 'yes' })).toBe('--answer takes allow or deny');
  expect(cliWorkerSocketRequest('p-cli', { steer: '  ' })).toBe('--steer needs text');
});

test('CLI-WORKER-SOCKET-COMMANDS: the worker command carries the three flags and keeps its listing form', () => {
  const program = new Command();
  registerWorkCommands(program);
  const workers = program.commands.find(cmd => cmd.name() === 'work')?.commands.find(cmd => cmd.name() === 'workers');
  expect(workers?.options.map(option => option.long)).toEqual(['--json', '--send', '--steer', '--answer']);
  expect(workers?.registeredArguments.map(arg => [arg.name(), arg.required])).toEqual([['pane', false]]);
});
