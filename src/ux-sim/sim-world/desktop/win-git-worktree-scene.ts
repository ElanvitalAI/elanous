import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGitCommand, setGitCommandRunnerForTesting } from '../../../git-fs/runner.js';
import { commitWorktree } from '../../../self-implement/seams.js';
import { createWorktree } from '../../../git-fs/worktree.js';
import { dispatchGitCommit } from '../../../tool-runtime/git-commit-runtime.js';
import type { SimWorldScenario } from '../types.js';

const bundled = 'C:\\App Files\\mingit\\cmd\\git.exe';
const system = 'C:\\Program Files\\Git\\cmd\\git.exe';
const project = 'C:\\한 글\\' + 'deep\\'.repeat(52) + 'src';
const config = ['-c', 'core.longpaths=true'];

function exercise(files: string[], expected: string, autocrlf: 'true' | 'unset') {
  const root = mkdtempSync(join(tmpdir(), 'git-scene-'));
  const repo = join(root, 'src');
  const calls: string[][] = [];
  const commitCwds: unknown[] = [];
  const env = { NODE_ENV: 'test' as const, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'empty'),
    GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = {
    platform: 'win32' as const,
    env: { PATH: 'C:\\App Files\\mingit\\cmd;C:\\Program Files\\Git\\cmd', ELANOUS_BUNDLED_GIT_DIR: 'C:\\App Files\\mingit' },
    existsSync: (path: string) => files.includes(path),
    spawn(command: string, args: string[], options: SpawnSyncOptions) {
      calls.push([command, ...args]);
      if (args.includes('commit')) commitCwds.push(options.cwd);
      // Only the process boundary translates the synthetic drive to the fixture.
      return spawnSync('git', args.map(arg => arg === project ? repo : arg), { ...options, cwd: options.cwd === project ? repo : options.cwd, env, encoding: 'utf8' });
    },
  };
  try {
    mkdirSync(repo);
    assert.equal(project.length, 270);
    const run = (args: string[], cwd = repo) => {
      const result = runGitCommand(cwd, args, { encoding: 'utf8' }, undefined, git);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    run(['init', '-q']);
    const content = 'first\r\nsecond\r\n';
    if (autocrlf === 'true') run(['config', 'core.autocrlf', 'true']);
    const indexed = autocrlf === 'true' ? 'first\nsecond\n' : content;
    writeFileSync(join(repo, 'notes.txt'), content);
    // Seed an existing LF index independently of the adapter's line-ending policy.
    run(autocrlf === 'true' ? ['-c', 'core.autocrlf=true', 'add', '--', 'notes.txt'] : ['add', '--', 'notes.txt']);
    dispatchGitCommit({ message: 'fixture', files: ['notes.txt'] }, { cwd: project, gitHost: git });
    assert.equal(run(['show', 'HEAD:notes.txt']), indexed);
    // A second change lets both production commit entry points make a real commit.
    writeFileSync(join(repo, 'worktree-proof.txt'), 'worktree commit\n');
    // Preserve the real commit entry point and runner; substitute only the Windows host at spawn.
    const hostRunner = (cwd: string, args: string[], options: SpawnSyncOptions) => {
      setGitCommandRunnerForTesting(undefined);
      try { return runGitCommand(cwd, args, options, undefined, git); }
      finally { setGitCommandRunnerForTesting(hostRunner); }
    };
    setGitCommandRunnerForTesting(hostRunner);
    try {
      const committed = commitWorktree(project, 'fixture');
      assert.equal(committed.ok, true, committed.out);
    } finally { setGitCommandRunnerForTesting(undefined); }
    assert.equal(run(['show', 'HEAD:worktree-proof.txt']), 'worktree commit\n');
    assert.equal(run(['show', 'HEAD:notes.txt']), indexed);
    // Replace the inode so Git must inspect the bytes even on a fast filesystem.
    writeFileSync(join(repo, 'replacement'), content);
    renameSync(join(repo, 'replacement'), join(repo, 'notes.txt'));
    const status = run(['status', '--porcelain']);
    const changes = run(['diff', '--', 'notes.txt']);
    run(['add', '--', 'notes.txt']);
    const row = {
      autocrlf: run(['config', '--default', 'unset', '--get', 'core.autocrlf']).trim(),
      longpaths: run(['config', '--get', 'core.longpaths']).trim(),
      status, diff: changes.length, staged: run(['diff', '--cached', '--', 'notes.txt']).length,
    };
    assert.deepEqual(row, { autocrlf, longpaths: 'true', status: '', diff: 0, staged: 0 });
    assert.equal(run(['show', ':notes.txt']), indexed);
    const tree = createWorktree({ repoRoot: repo, branch: 'topic', worktreeRoot: join(root, 'deep/'.repeat(54)) },
      { git, spawn: git.spawn });
    assert.ok(tree.path.length > 260);
    assert.deepEqual(calls.filter(row => row.includes('worktree') && row.includes('add')),
      [[expected, ...config, 'worktree', 'add', '-b', 'topic', tree.path, 'HEAD']]);
    assert.deepEqual(calls.filter(row => row.includes('commit')), [
      [expected, ...config, 'commit', '-m', 'fixture\n\nCo-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>\n'],
      [expected, ...config, 'commit', '-m', 'fixture'],
    ]);
    assert.deepEqual(commitCwds, [project, project]);
    assert.equal(run(['show', 'HEAD:notes.txt'], tree.path), indexed);
    assert.equal(readFileSync(join(tree.path, 'notes.txt'), 'utf8'), content);
    const diff = run(['diff', '--exit-code', 'HEAD', '--', 'notes.txt'], tree.path);
    assert.equal(diff, '');
    return { ...row, git: calls[0]![0], pathLength: project.length, checkoutLength: tree.path.length };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-GIT-WORKTREE-SCENE',
    title: 'MinGit commits a CRLF file and adds one long worktree',
    async run(ctx) {
      ctx.recorder.event('git.worktree.bundled', exercise([bundled], bundled, 'unset'));
      return { ok: true };
    },
  },
  {
    id: 'WIN-GIT-WORKTREE-SCENE-EDGES',
    title: 'Prefer system Git, preserve CRLF and report missing Git',
    async run(ctx) {
      const observation = exercise([system, bundled], system, 'true');
      const absent = {
        platform: 'win32' as const, env: { PATH: '', ELANOUS_BUNDLED_GIT_DIR: 'C:\\App Files\\mingit' },
        existsSync: () => false, spawn() { throw new Error('unexpected spawn'); },
      };
      const missing = runGitCommand(project, ['commit', '-m', 'missing'], {}, undefined, absent);
      const missingHostRunner = (cwd: string, args: string[], options: SpawnSyncOptions) => {
        setGitCommandRunnerForTesting(undefined);
        try { return runGitCommand(cwd, args, options, undefined, absent); }
        finally { setGitCommandRunnerForTesting(missingHostRunner); }
      };
      setGitCommandRunnerForTesting(missingHostRunner);
      try {
        const failed = commitWorktree(project, 'missing');
        assert.equal(failed.ok, false);
        assert.match(failed.out, /needs-git/);
      } finally { setGitCommandRunnerForTesting(undefined); }
      assert.throws(() => createWorktree({ repoRoot: project, worktreeRoot: project, branch: 'topic' },
        { git: absent }), /needs-git/);
      assert.equal(missing.status, null);
      assert.equal(missing.stderr, 'needs-git');
      ctx.recorder.event('git.worktree.edges', { ...observation, missing: missing.stderr });
      return { ok: true };
    },
  },
];
