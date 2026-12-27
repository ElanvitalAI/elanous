import { expect, test } from 'bun:test';
import { checkCommitDurable } from './check-durability.js';
import { runTestFolders } from './test-folders.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sha = '0123456789012345678901234567890123456789';
test('forge and HQ require positive, well-formed answers', () => {
  let forge = '', forgeStatus: number | null = 0, hq = '', hqStatus: number | null = 0;
  const calls: string[] = [];
  const run = ((cmd: string) => { calls.push(cmd); return cmd === 'git' ? { status: forgeStatus, stdout: forge } : { status: hqStatus, stdout: hq }; }) as never;
  const at = { run, repoUrl: () => 'https://github.com/example/repo.git', hq: () => 'hq-example', localHost: () => 'worker' };
  expect(checkCommitDurable(sha, at)).toBe(false);
  forge = '{broken'; expect(checkCommitDurable(sha, at)).toBe(false);
  forge = JSON.stringify({ sha: 'other' }); expect(checkCommitDurable(sha, at)).toBe(false);
  forge = `${sha}\trefs/heads/main\n`; expect(checkCommitDurable(sha, at)).toBe(true);
  forgeStatus = null; hq = 'refs/heads/saved\n'; expect(checkCommitDurable(sha, at)).toBe(true);
  hqStatus = null; expect(checkCommitDurable(sha, at)).toBe(false);
  hqStatus = 0; hq = 'unknown'; expect(checkCommitDurable(sha, at)).toBe(false);
  expect(checkCommitDurable('not-a-sha', at)).toBe(false);
  expect(calls).toContain('git'); expect(calls).toContain('ssh');
});

test('a cut check after a real install is removed but ignored personal files are kept', () => {
  const root = mkdtempSync(join(tmpdir(), 'reap-install-'));
  try {
    const run = (cwd: string, command: string, args: string[]) => {
      const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, BUN_INSTALL_CACHE_DIR: join(root, 'cache'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' } });
      if (result.status !== 0) throw Error(`${command} failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    const source = join(root, 'source'); mkdirSync(join(source, 'vendor', 'fixture'), { recursive: true });
    writeFileSync(join(source, '.gitignore'), 'node_modules/\nprivate.txt\n');
    writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'reap-install-fixture', dependencies: { fixture: 'file:vendor/fixture' } }));
    writeFileSync(join(source, 'vendor', 'fixture', 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }));
    run(source, 'git', ['init', '-q']);
    run(source, 'git', ['add', '.']);
    run(source, 'git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture']);
    const sha = run(source, 'git', ['rev-parse', 'HEAD']);
    const checks = join(root, 'checks'); mkdirSync(checks);
    const make = (name: string) => {
      const dir = join(checks, `elanous-gate-remote-${name}`), tree = join(dir, 't');
      mkdirSync(dir); run(root, 'git', ['clone', '-q', source, tree]);
      writeFileSync(join(dir, 'commits'), `${sha}\n`);
      run(tree, 'bun', ['install', '--offline', '--no-save']);
      return { dir, tree };
    };
    const installed = make('installed'), personal = make('personal'), tracked = make('tracked');
    expect(existsSync(join(installed.tree, 'node_modules', 'fixture', 'package.json'))).toBe(true);
    writeFileSync(join(personal.tree, 'private.txt'), 'personal data');
    writeFileSync(join(tracked.tree, 'node_modules', 'owned.txt'), 'tracked data');
    run(tracked.tree, 'git', ['add', '-f', 'node_modules/owned.txt']);
    writeFileSync(join(tracked.tree, 'node_modules', 'owned.txt'), 'changed data');
    const policy = { roots: [checks], name_prefixes: ['elanous-gate-remote-'], idle_hours: 1, max_seconds: 60, batch: 10 };
    const deps = { now: () => Date.now() + 8 * 3_600_000, uid: process.getuid!(), inUse: () => '', freeBytes: () => 0, durable: (value: string) => value === sha };
    const result = runTestFolders({ apply: true, policy, stateRoot: join(root, 'state') }, deps);
    expect(result.removed).toBe(1);
    expect(existsSync(installed.dir)).toBe(false);
    expect(existsSync(personal.dir)).toBe(true);
    expect(existsSync(tracked.dir)).toBe(true);
    expect(result.kept['changed or added files']).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
