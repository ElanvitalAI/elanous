import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { cliWorkerSocketRequest, registerWorkCommands } from './work-cli.js';
import { releaseProbe } from '../ux-sim/sim-world/supervisors/work-release-seat-path-enoent.js';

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

test('work release accepts empty and isolated seat environments without NODE_ENV', () => {
  const root = mkdtempSync(join(tmpdir(), 'work-release-types-'));
  try {
    const fixture = join(root, 'release-env.ts');
    const docsRoots = resolve(import.meta.dir, '../knowledge/docs-roots.ts');
    writeFileSync(fixture, `
import { defaultSeatStateRoot } from ${JSON.stringify(docsRoots)};
defaultSeatStateRoot({});
defaultSeatStateRoot({ ELANOUS_STATE_DIR: 'isolated' });
defaultSeatStateRoot(process.env);
`);
    // changed-tsc's PWA-env pass adds Next's required NODE_ENV to Bun's process environment.
    const program = ts.createProgram([
      fixture, require.resolve('bun-types/index.d.ts'),
      resolve(import.meta.dir, '../ux-sim/sim-world/supervisors/work-release-seat-path-enoent.ts'),
      resolve(import.meta.dir, '../../types/next-process-env-mirror.d.ts'),
    ], {
      noEmit: true, strict: true, skipLibCheck: true, types: [],
      target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true,
    });
    const diagnostics = ts.getPreEmitDiagnostics(program).map(diagnostic =>
      `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
    expect(diagnostics).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('work release finds the HQ hand under an empty state seats root', () => {
  expect(releaseProbe('hq')).toMatchObject({ rc: 0, status: 'done', claim: { writer: 'swapped' }, coordinator: 'OP', worktrees: [{ removed: true }], errors: [] });
});

test('work release never crosses an isolated root to inspect the HQ hand', () => {
  expect(releaseProbe('isolated')).toMatchObject({ rc: 1, status: 'partial', worktrees: [], errors: [expect.stringContaining('no seat directory')] });
});
