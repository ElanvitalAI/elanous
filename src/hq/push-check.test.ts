import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureHqPrePushHook, HQ_PUSH_CHECK_COMMAND, recordHqRemoteCheckPass } from './push-check.js';

test('HQ pre-push hook blocks unchecked HEADs with command and allows checked HEADs without worktreeConfig', () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-push-check-test-'));
  const origin = join(root, 'origin.git');
  const bare = join(root, 'repo.git');
  const wt = join(root, 'wt');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  try {
    execFileSync('git', ['init', '-q', '--bare', origin], { env });
    execFileSync('git', ['init', '-q', '--bare', bare], { env });
    ensureHqPrePushHook(bare);

    execFileSync('git', ['--git-dir', bare, 'worktree', 'add', '-q', '--orphan', '-b', 'work/TC-test', wt], { env });
    git(wt, 'config', 'user.name', 'Test');
    git(wt, 'config', 'user.email', 'test@example.invalid');
    writeFileSync(join(wt, 'file.ts'), 'export const v = 1;\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-qm', 'first');
    const head1 = git(wt, 'rev-parse', 'HEAD');

    const refused = spawnSync('git', ['push', '-q', origin, 'HEAD:refs/heads/work/TC-test'], { cwd: wt, env, encoding: 'utf8' });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(HQ_PUSH_CHECK_COMMAND);

    const gateEnv = { ...env, ELANOUS_HQ_GATE_TARGET: origin };
    const mixed = spawnSync('git', ['push', '-q', origin, `HEAD:refs/elanous/gate/${head1}`, 'HEAD:refs/heads/unchecked'], { cwd: wt, env: gateEnv, encoding: 'utf8' });
    expect(mixed.status).not.toBe(0);
    expect(mixed.stderr).toContain(HQ_PUSH_CHECK_COMMAND);
    const mismatch = spawnSync('git', ['push', '-q', origin, 'HEAD:refs/elanous/gate/not-the-commit'], { cwd: wt, env: gateEnv, encoding: 'utf8' });
    expect(mismatch.status).not.toBe(0);
    expect(mismatch.stderr).toContain(HQ_PUSH_CHECK_COMMAND);
    git(wt, 'remote', 'add', 'origin', origin);
    const forgeGate = spawnSync('git', ['push', '-q', 'origin', `HEAD:refs/elanous/gate/${head1}`], { cwd: wt, env: gateEnv, encoding: 'utf8' });
    expect(forgeGate.status).not.toBe(0);

    recordHqRemoteCheckPass(wt, head1, 'ci-typecheck-changed', 'msb1');
    const allowed = spawnSync('git', ['push', '-q', origin, 'HEAD:refs/heads/work/TC-test'], { cwd: wt, env, encoding: 'utf8' });
    expect(allowed.status).toBe(0);
    expect(git(origin, 'rev-parse', 'refs/heads/work/TC-test')).toBe(head1);

    writeFileSync(join(wt, 'file.ts'), 'export const v = 2;\n');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-qm', 'second');
    const refusedSecond = spawnSync('git', ['push', '-q', origin, 'HEAD:refs/heads/work/TC-test'], { cwd: wt, env, encoding: 'utf8' });
    expect(refusedSecond.status).not.toBe(0);
    expect(refusedSecond.stderr).toContain(HQ_PUSH_CHECK_COMMAND);

    // Deleting a remote branch has zero local OID and must not be blocked.
    const deletePush = spawnSync('git', ['push', '-q', origin, ':refs/heads/work/TC-test'], { cwd: wt, env, encoding: 'utf8' });
    expect(deletePush.status).toBe(0);

    expect(spawnSync('git', ['--git-dir', bare, 'config', '--get', 'extensions.worktreeConfig'], { env, encoding: 'utf8' }).status).not.toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('refuses to overwrite an unmanaged hook', () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-hook-install-'));
  try {
    execFileSync('git', ['init', '-q', '--bare', root]);
    const hook = join(root, 'hooks', 'pre-push');
    const existing = '#!/bin/sh\nexit 0\n';
    writeFileSync(hook, existing, { mode: 0o755 });
    expect(() => ensureHqPrePushHook(root)).toThrow(/pre-push/);
    expect(readFileSync(hook, 'utf8')).toBe(existing);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reinstall restores hook execution and refuses an unchecked push', () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-hook-mode-'));
  try {
    const origin = join(root, 'origin.git');
    const bare = join(root, 'repo.git');
    const wt = join(root, 'wt');
    execFileSync('git', ['init', '-q', '--bare', origin]);
    execFileSync('git', ['init', '-q', '--bare', bare]);
    ensureHqPrePushHook(bare);
    chmodSync(join(bare, 'hooks', 'pre-push'), 0o644);
    ensureHqPrePushHook(bare);
    execFileSync('git', ['--git-dir', bare, 'worktree', 'add', '-q', '--orphan', '-b', 'work/test', wt]);
    execFileSync('git', ['-C', wt, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'first']);
    const push = spawnSync('git', ['-C', wt, 'push', origin, 'HEAD:refs/heads/test'], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    expect(push.status).not.toBe(0);
    expect(push.stderr).toContain(HQ_PUSH_CHECK_COMMAND);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
