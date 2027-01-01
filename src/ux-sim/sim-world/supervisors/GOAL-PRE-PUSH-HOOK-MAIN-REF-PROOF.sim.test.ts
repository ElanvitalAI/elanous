import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { capsulePushSetup } from '../../../worker/capsule-pre-push.js';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { layoutProof } from './GOAL-PRE-PUSH-HOOK-MAIN-REF-PROOF.js';
import { baselinePushProof } from './goal-case-repair-171de6be-6642-1-proof.js';

test('a refused baseline slot blocks the push as unmeasured while a changed-file error remains red', () => {
  const root = mkdtempSync(join(tmpdir(), 'baseline-slot-proof-'));
  try {
    const { unmeasured, red } = baselinePushProof(root);
    expect(unmeasured.status).toBe(1);
    expect(unmeasured.remoteUnchanged).toBe(true);
    expect(unmeasured.stderr).toContain('pre-push-tsc-unmeasured');
    expect(unmeasured.stderr).toContain('baseline compiler slot');
    expect(unmeasured.stderr).toContain('ledger full');
    expect(unmeasured.stderr).not.toContain('Fix these errors');
    expect(unmeasured.feedback.retry).toBe(false);
    expect(unmeasured.feedback.message).toContain('baseline compiler slot');
    expect(red.status).toBe(1);
    expect(red.remoteUnchanged).toBe(true);
    expect(red.stderr).toContain('pre-push-tsc-red');
    expect(red.stderr).toContain('TS2322');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('capsule worktree resolves main by URL, fetches missing main and distinguishes unavailable history from TS errors', () => {
  // Nested fixture checkouts inherit the enclosing capsule's types-elsewhere marker.
  // Keep the fixture outside that checkout so this test actually runs the compiler.
  const repo = resolve(import.meta.dir, '../../../..');
  const rel = relative(repo, tmpdir());
  const nested = rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
  const cleanEnv = { ...process.env };
  delete cleanEnv.TMPDIR; delete cleanEnv.TMP; delete cleanEnv.TEMP;
  const fixtureTemp = nested ? execFileSync(process.execPath, ['-e', "process.stdout.write(require('node:os').tmpdir())"], { env: cleanEnv, encoding: 'utf8' }) : tmpdir();
  const root = mkdtempSync(join(fixtureTemp, 'capsule-main-'));
  const cwd = join(root, 'repair');
  const upstream = join(root, 'upstream.git');
  const destination = join(root, 'destination.git');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', ELANOUS_TSC_SLOTS: '0', ELANOUS_TSC_BASE_CACHE_DIR: join(root, 'base') };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const push = () => spawnSync('git', ['push', '-q', destination, 'HEAD:refs/heads/repair'], { cwd, env, encoding: 'utf8' });
  const commit = (value: string) => {
    writeFileSync(join(cwd, 'src/change.ts'), 'const x: number = ' + value + ';');
    git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  };
  try {
    const cache = join(root, 'cache');
    execFileSync('git', ['init', '-q', '-b', 'main', cache], { env });
    execFileSync('git', ['-C', cache, 'worktree', 'add', '-q', '--orphan', '-b', 'repair', cwd], { env });
    git('init', '-q', '--bare', upstream);
    git('init', '-q', '--bare', destination);
    mkdirSync(join(cwd, 'src'));
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\nscripts\n');
    // This miniature repository owns only the changed-TS checker. Linking all scripts
    // also advertises harvest gates whose policies and repository tree it doesn't have.
    mkdirSync(join(cwd, 'scripts'));
    for (const path of ['scripts/ci-typecheck-changed.ts', 'node_modules'])
      symlinkSync(resolve(import.meta.dir, '../../../..', path), join(cwd, path));
    for (const name of ['tsconfig', 'tsconfig.gate', 'tsconfig.pwa-env']) {
      writeFileSync(join(cwd, name + '.json'), JSON.stringify({ compilerOptions: { types: [], skipLibCheck: true }, include: ['src/**/*.ts'] }));
    }
    commit('1');
    const url = loadRemoteUniversePolicy().repoUrl;
    git('config', 'url.' + upstream + '.insteadOf', url);
    git('remote', 'add', 'mirror', url);
    git('push', '-q', 'mirror', 'HEAD:refs/heads/main');
    expect(git('for-each-ref', '--format=%(refname)', 'refs/remotes')).toBe('refs/remotes/mirror/main');
    execFileSync('sh', ['-c', capsulePushSetup()], { cwd, env });
    const green = commit('2');
    const clean = push();
    expect(clean.stderr).toBe('');
    expect(clean.status).toBe(0);
    expect(git('--git-dir', destination, 'rev-parse', 'repair')).toBe(green);
    expect(git('for-each-ref', 'refs/capsule-hook')).toBe('');

    git('remote', 'remove', 'mirror');
    commit('"broken"');
    const red = push();
    expect(red.status, `stdout: ${red.stdout}\nstderr: ${red.stderr}`).not.toBe(0);
    expect(red.stderr).toContain('pre-push-tsc-red');
    expect(red.stderr).toContain('TS2322');
    expect(git('for-each-ref', 'refs/capsule-hook')).toBe('');

    git('--git-dir', upstream, 'update-ref', '-d', 'refs/heads/main');
    commit('3');
    const missing = push();
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('main-base-unresolved');
    expect(missing.stderr).not.toContain('pre-push-tsc-red');
    const ledger = readFileSync(join(git('config', 'core.hooksPath'), 'events.jsonl'), 'utf8');
    expect(ledger.trim().split('\n').map(line => JSON.parse(line).kind)).toEqual(['pre-push-tsc-red', 'main-base-unresolved']);
    expect(git('--git-dir', destination, 'rev-parse', 'repair')).toBe(green);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('interleaved linked hooks each check against their own fetched main', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-race-'));
  const cwd = join(root, 'first');
  const second = join(root, 'second');
  const upstream = join(root, 'upstream.git');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  try {
    mkdirSync(join(cwd, 'scripts'), { recursive: true });
    git('init', '-q', '-b', 'repair');
    git('init', '-q', '--bare', upstream);
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'),
      "import { appendFileSync } from 'node:fs'; appendFileSync(process.env.TRACE!, process.env.TSC_BASE_REF + '\\n');");
    git('add', '.');
    const commit = (name: string) => {
      git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', name);
      return git('rev-parse', 'HEAD');
    };
    const firstMain = commit('first main');
    const secondMain = commit('second main');
    const head = commit('repair');
    git('push', '-q', upstream, firstMain + ':refs/heads/main', secondMain + ':refs/heads/next');
    git('config', 'url.' + upstream + '.insteadOf', loadRemoteUniversePolicy().repoUrl);
    git('worktree', 'add', '-q', '--detach', second, head);
    const install = (dir: string) => {
      execFileSync('sh', ['-c', capsulePushSetup()], { cwd: dir, env });
      return join(git('-C', dir, 'config', 'core.hooksPath'), 'pre-push');
    };
    const firstHook = install(cwd);
    const secondHook = install(second);
    // Pause A after the real fetch. Advance upstream and run B to completion before A reads.
    writeFileSync(join(root, 'git'), `#!/bin/sh
set -eu
export PATH="$ORIGINAL_PATH"
git "$@"
if [ "$1" = fetch ]; then
  if [ "$FAIL_AFTER_FETCH" = yes ]; then exit 1; fi
  git --git-dir="$UPSTREAM" update-ref refs/heads/main "$NEXT_MAIN"
  cd "$SECOND"
  printf 'HEAD %s refs/heads/repair -\\n' "$PROPOSED" | "$SECOND_HOOK"
fi
`, { mode: 0o755 });
    const trace = join(root, 'trace');
    const run = (fail: string) => spawnSync(firstHook, [], {
      cwd, encoding: 'utf8', input: `HEAD ${head} refs/heads/repair -\n`,
      env: { ...env, PATH: root + ':' + process.env.PATH, ORIGINAL_PATH: process.env.PATH, TRACE: trace, UPSTREAM: upstream,
        SECOND: second, SECOND_HOOK: secondHook, NEXT_MAIN: secondMain, PROPOSED: head, FAIL_AFTER_FETCH: fail },
    });
    const result = run('no');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(readFileSync(trace, 'utf8').trim().split('\n')).toEqual([secondMain, firstMain]);
    expect(git('for-each-ref', 'refs/capsule-hook')).toBe('');
    const failed = run('yes');
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('main-base-unresolved');
    expect(git('for-each-ref', 'refs/capsule-hook')).toBe('');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('scene GOAL-PRE-PUSH-HOOK-MAIN-REF-PROOF passes on both engines', async () => {
  const only = 'GOAL-PRE-PUSH-HOOK-MAIN-REF-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'main-ref-pack-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);

test('E1: the installed hook reverted to origin/main refuses the same valid repairs', async () => {
  for (const layout of ['no-origin-main', 'non-origin-remote'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'main-ref-off-'));
    try {
      const seen = await layoutProof(root, layout, true);
      expect([seen.hooked, seen.mutated, seen.noOriginMain, seen.state, seen.delivered, seen.reported])
        .toEqual([true, true, true, 'blocked', false, false]);
      expect(seen.reason).toContain('git merge-base');
      expect(seen.reason).toContain('origin/main');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 300_000);
