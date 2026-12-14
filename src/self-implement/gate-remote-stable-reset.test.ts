import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteScript } from './gate-remote.js';

test('stable checkout resets tracked edits and cleans untracked files after fetching', () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-stable-reset-'));
  const home = join(root, 'home');
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const run = (cmd: string, args: string[], cwd = root) => {
    const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  try {
    const src = join(root, 'src'); const mirror = join(root, 'mirror.git');
    mkdirSync(src); mkdirSync(home);
    run('git', ['init', '-q', src]);
    writeFileSync(join(src, 'tracked'), 'original\n');
    run('git', ['-C', src, 'add', 'tracked']);
    run('git', ['-C', src, '-c', 'user.name=test', '-c', 'user.email=t@t', 'commit', '-qm', 'live']);
    const live = run('git', ['-C', src, 'rev-parse', 'HEAD']);
    run('git', ['init', '-q', '--bare', mirror]);
    run('git', ['-C', src, 'push', '-q', mirror, `HEAD:refs/elanous/gate/${live}`]);
    const slot = join(home, '.cache/elanous/gate-remote/slot1/checkout');
    mkdirSync(join(home, '.cache/elanous/gate-remote/slot1'), { recursive: true });
    run('git', ['clone', '-q', '--shared', '--no-checkout', mirror, slot]);
    run('git', ['-C', slot, 'checkout', '-q', '--detach', live]);
    writeFileSync(join(slot, 'tracked'), 'modified\n');
    writeFileSync(join(slot, 'untracked'), 'leftover\n');
    const bin = join(home, '.bun/bin'); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const script = remoteScript({ mirror, commit: live, fetchShas: [live], argv: ['sh', '-c', 'echo RESET_GATE_RAN'], installPwa: false, stableCheckout: true, hostCap: 1, slotDir: join(root, 'locks') });
    const result = spawnSync('sh', ['-s'], { input: script, env, encoding: 'utf8', timeout: 30000 });
    expect(result.stderr).not.toContain('__GATE_REMOTE_INFRA=');
    expect(result.stdout).toContain('RESET_GATE_RAN');
    expect(readFileSync(join(slot, 'tracked'), 'utf8')).toBe('original\n');
    expect(existsSync(join(slot, 'untracked'))).toBe(false);
    expect(run('git', ['-C', slot, 'rev-parse', 'HEAD'])).toBe(live);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('ordinary checkout keeps its non-force command and never runs stable reset', () => {
  const commit = 'a'.repeat(40);
  const script = remoteScript({ mirror: '~/m.git', commit, fetchShas: [commit], argv: ['true'], installPwa: false });
  expect(script).toContain(`git checkout -q --detach ${commit}`);
  expect(script).not.toContain('git -C "$T" reset --hard -q');
  expect(script).not.toContain('git -C "$T" clean -ffd -q');
});
