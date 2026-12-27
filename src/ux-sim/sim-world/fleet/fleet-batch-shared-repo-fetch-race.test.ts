import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { syncBaseWithRemote, type GitRunner } from '../../../git-fs/worktree.js';
import { createSimWorldRecorder } from '../recorder.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios } from './fleet-batch-shared-repo-fetch-race.js';

test('a shallow fetch retries a transient shallow.lock collision', () => {
  const repo = mkdtempSync(join(tmpdir(), 'fleet-fetch-'));
  const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  try {
    expect(git('init', '-q').status).toBe(0);
    expect(git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'base').status).toBe(0);
    expect(git('remote', 'add', 'origin', repo).status).toBe(0);
    const branch = git('branch', '--show-current').stdout.trim();
    let fetches = 0;
    const runner: GitRunner = (args) => {
      if (args.join(' ') === 'rev-parse --is-shallow-repository') return { status: 0, stdout: 'true\n', stderr: '' };
      if (args[0] === 'fetch' && ++fetches === 1) return { status: 1, stdout: '', stderr: "fatal: Unable to create shallow.lock: File exists." };
      const result = git(...args);
      return { status: result.status, signal: result.signal, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    };
    expect(syncBaseWithRemote(repo, branch, false, runner).freshness).toBe('remote-synced');
    expect(fetches).toBe(2);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('different branches serialize and live/dead owners are handled in the same shallow repository', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-fetch-scene-'));
  const scenario = simWorldScenarios[0]!;
  const run = { world: 'fleet', engine: 'graph', seed: 1 } as const;
  try {
    expect(await scenario.run({ ...run, scenarioId: scenario.id, universeRoot, random: () => 0,
      device: () => { throw new Error('no devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: createSimWorldRecorder({ ...run, dir: universeRoot, scenario: scenario.id }),
    })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('unrelated skip and non-lock failure retain their results', () => {
  let fetches = 0;
  const runner: GitRunner = (args) => {
    if (args[0] === 'show-ref') return { status: 1, stdout: '', stderr: '' };
    if (args[0] === 'ls-remote') return { status: 0, stdout: `${'a'.repeat(40)}\trefs/heads/main\n`, stderr: '' };
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return { status: 0, stdout: 'false\n', stderr: '' };
    if (args[0] === 'fetch') { fetches++; return { status: 1, stdout: '', stderr: 'permission denied' }; }
    return { status: 1, stdout: '', stderr: '' };
  };
  expect(syncBaseWithRemote('/nonexistent', 'main', true, runner)).toEqual({ checkout: 'main', freshness: 'local-only' });
  expect(() => syncBaseWithRemote('/nonexistent', 'main', false, runner)).toThrow('permission denied');
  expect(fetches).toBe(1);
});

test('tree CLI runs the registered scene in an isolated universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-fetch-cli-'));
  try {
    for (const seed of ['1', '2', '3']) {
      const result = await simCli(['sim', 'world', 'run', 'fleet', '--only', 'FLEET-BATCH-SHARED-REPO-FETCH-RACE', '--engine', 'graph', '--seed', seed], {
        mode: 'spawn', allowPaths: [['sim', 'world', 'run']], stateRoot: join(root, seed), configRoot: join(root, seed, 'config'),
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('FLEET-BATCH-SHARED-REPO-FETCH-RACE');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);


test('synthetic shallow runner preserves non-lock fetch failures without a repository', () => {
  const runner: GitRunner = (args) => {
    if (args[0] === 'show-ref') return { status: 1, stdout: '', stderr: '' };
    if (args[0] === 'ls-remote') return { status: 0, stdout: `${'a'.repeat(40)}\trefs/heads/main\n`, stderr: '' };
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return { status: 0, stdout: 'true\n', stderr: '' };
    if (args[0] === 'fetch') return { status: 1, stdout: '', stderr: 'permission denied' };
    return { status: 1, stdout: '', stderr: '' };
  };
  expect(() => syncBaseWithRemote('/nonexistent', 'main', false, runner)).toThrow('permission denied');
});
