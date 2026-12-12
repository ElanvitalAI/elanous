import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteScript } from './gate-remote.js';

test('stable slot survives mirror prune with 1000 dangling refs and runs next gate', () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-dangling-'));
  const run = (cmd: string, args: string[], cwd = root) => {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  try {
    const mirror = join(root, 'mirror.git');
    run('git', ['init', '-q', '--bare', mirror]);
    const src = join(root, 'src'); mkdirSync(src); run('git', ['init', '-q', src]);
    run('git', ['-C', src, '-c', 'user.name=test', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'live']);
    const live = run('git', ['-C', src, 'rev-parse', 'HEAD']);
    run('git', ['-C', src, 'push', '-q', mirror, `HEAD:refs/heads/main`, `HEAD:refs/elanous/gate/${live}`]);
    const home = join(root, 'home'); const slot = join(home, '.cache/elanous/gate-remote/slot1/checkout');
    mkdirSync(join(home, '.cache/elanous/gate-remote/slot1'), { recursive: true });
    run('git', ['clone', '-q', '--shared', mirror, slot]);
    run('git', ['-C', slot, 'checkout', '-q', '--detach', live]);
    run('git', ['-C', src, '-c', 'user.name=test', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'pruned']);
    const dead = run('git', ['-C', src, 'rev-parse', 'HEAD']);
    run('git', ['-C', src, 'push', '-q', mirror, `HEAD:refs/heads/temp`]);
    const updates = Array.from({length: 1001}, (_, i) => `update ${i === 1000 ? 'refs/remotes/origin/stale' : `refs/elanous/gate/stale${i}`} ${dead}`).join('\n') + '\n';
    const update = spawnSync('git', ['-C', slot, 'update-ref', '--stdin'], { input: updates, encoding: 'utf8' }); expect(update.status).toBe(0);
    run('git', ['--git-dir', mirror, 'update-ref', '-d', 'refs/heads/temp']);
    run('git', ['--git-dir', mirror, 'reflog', 'expire', '--expire=now', '--all']);
    run('git', ['--git-dir', mirror, 'prune', '--expire=now']);
    expect(spawnSync('git', ['-C', slot, 'cat-file', '-e', dead]).status).not.toBe(0);
    // A dangling local branch also poisons fetch's negotiation.
    const branch = join(slot, '.git/refs/heads/dangling');
    mkdirSync(join(slot, '.git/refs/heads'), { recursive: true });
    writeFileSync(branch, `${dead}\n`);
    const bin = join(root, 'bin'); mkdirSync(bin); writeFileSync(join(bin, 'bun'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const script = remoteScript({ mirror, commit: live, fetchShas: [live], argv: ['sh', '-c', 'echo GATE_RAN'], installPwa: false, stableCheckout: true, hostCap: 1, slotDir: join(root, 'locks') });
    const result = spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` }, timeout: 30000 });
    expect(result.stderr).not.toContain('GATE_REMOTE_INFRA');
    expect(result.stdout).toContain('GATE_RAN');
    expect(run('git', ['-C', slot, 'rev-parse', 'refs/elanous/gate/' + live])).toBe(live);
    expect(run('git', ['-C', slot, 'for-each-ref', '--format=%(refname)', 'refs/heads/dangling'])).toBe('');
    expect(run('git', ['-C', slot, 'for-each-ref', '--format=%(refname)', 'refs/elanous/gate/stale', 'refs/remotes/origin/stale'])).toBe('');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
