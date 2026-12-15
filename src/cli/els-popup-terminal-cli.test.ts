import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import type { SimWorldPack } from '../ux-sim/sim-world/types.js';
import { Command } from 'commander';
import { registerPopupTerminalCommands } from './els-popup-terminal-cli.js';
import { createFederation } from '../els/federation.js';
import type { ElsRequest } from '../els/protocol.js';

test('popup terminal commands have a standalone registrar and preserve input options', () => {
  const side = new Command('side');
  registerPopupTerminalCommands(side, { emit: () => {}, hitlTimeoutMs: 60_000 });
  const term = side.commands.find(command => command.name() === 'term');
  expect(term).toBeDefined();
  expect(term?.commands.map(command => command.name())).toEqual(['open', 'send', 'focus', 'keys', 'read', 'close', 'owner-stdio']);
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
  await side.parseAsync(['term', 'focus', 'test-host:w1/t1/p1234'], { from: 'user' });
  expect(requests).toEqual([
    { op: 'popup-terminal', action: 'keys', pane: 'test-host:w1/t1/p1234', keys: ['left'] },
    { op: 'popup-terminal', action: 'focus', pane: 'test-host:w1/t1/p1234' },
  ]);
  expect(results).toEqual([{ exitCode: 0, message: 'ok' }, { exitCode: 0, message: 'ok' }]);
});

const { scenarios, world, seed, fixture } = parse(readFileSync(new URL(
  '../ux-sim/worlds/packs/land/GOAL-POST-LAND-CORE-45571-PROOF.yaml', import.meta.url,
), 'utf8')) as SimWorldPack & { seed: number; fixture: { pane: string; text: string; hitlTimeoutMs: number } };

test('CLI preparation uses the local transport configured by federation', async () => {
  const requests: ElsRequest[] = [];
  const fed = createFederation({
    localHost: fixture.pane.split(':')[0]!, registry: { hosts: [], rejected: [] },
    fetchJson: async () => { throw new Error('unexpected remote request'); },
    askLocal: async request => { requests.push(request); return { exitCode: 0, message: 'prepared' }; },
  });
  const side = new Command('side');
  const results: unknown[] = [];
  registerPopupTerminalCommands(side, { emit: result => results.push(result), hitlTimeoutMs: fixture.hitlTimeoutMs, federation: () => fed });
  const { pane, text } = fixture;
  await side.parseAsync(['term', 'send', pane, text, '--no-enter'], { from: 'user' });
  expect(requests).toEqual([{ op: 'popup-terminal', action: 'send', pane, text, enter: false }]);
  expect(results).toEqual([{ exitCode: 0, message: 'prepared' }]);
});

test('popup proof runs the registered CLI and mobile POST through to synthetic PTY writes', async () => {
  const scenario = scenarios[0].id;
  const stateRoot = mkdtempSync(join(tmpdir(), 'popup-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: world,
      seed,
      engine: 'both',
      only: scenario,
      stateRoot,
      runId: scenario,
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => row.engine)).toEqual(['legacy', 'graph']);
    for (const row of result.scenarios) {
      const evidence = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line)).find(event => event.kind === 'done-when');
      expect(evidence?.data).toMatchObject({ pass: true });
      expect(row.verdict).toBe('pass');
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
