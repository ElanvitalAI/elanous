import { test, expect } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteScript } from './gate-remote.js';

test('stable slot survives mirror prune with 1000 dangling refs and runs next gate', async () => {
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
    run('git', ['-C', slot, 'checkout', '-q', '--detach', dead]);
    const updates = Array.from({length: 1001}, (_, i) => `update ${i === 1000 ? 'refs/remotes/origin/stale' : `refs/elanous/gate/stale${i}`} ${dead}`).join('\n') + '\n';
    const update = spawnSync('git', ['-C', slot, 'update-ref', '--stdin'], { input: updates, encoding: 'utf8' }); expect(update.status).toBe(0);
    run('git', ['--git-dir', mirror, 'update-ref', '-d', 'refs/heads/temp']);
    run('git', ['--git-dir', mirror, 'reflog', 'expire', '--expire=now', '--all']);
    run('git', ['--git-dir', mirror, 'prune', '--expire=now']);
    expect(spawnSync('git', ['-C', slot, 'cat-file', '-e', dead]).status).not.toBe(0);
    writeFileSync(join(slot, 'stale-slot-output'), 'left by the previous run\n');
    // A dangling local branch also poisons fetch's negotiation.
    const branch = join(slot, '.git/refs/heads/dangling');
    mkdirSync(join(slot, '.git/refs/heads'), { recursive: true });
    writeFileSync(branch, `${dead}\n`);
    const bin = join(home, '.bun/bin'); mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, 'bun'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const script = remoteScript({ mirror, commit: live, fetchShas: [live], argv: ['sh', '-c', 'echo GATE_RAN'], installPwa: false, stableCheckout: true, hostCap: 1, slotDir: join(root, 'locks') });
    // Exercise the real generated script's read/write failures, then retry the same slot.
    const realGit = run('which', ['git']);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor arg in "$@"; do if [ "$arg" = "$FAIL_GIT" ]; then exit 42; fi; done\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
    const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` };
    for (const [command, marker] of [['for-each-ref', 'slot-refs'], ['update-ref', 'slot-prune']]) {
      const failure = spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', env: { ...env, FAIL_GIT: command }, timeout: 30000 });
      expect(failure.stderr).toContain(`__GATE_REMOTE_INFRA=${marker}`);
      expect(failure.stdout).not.toContain('GATE_RAN');
    }
    // Hold the actual update-ref invocation *after* its transaction commits but before
    // run.sh can reset the dangling HEAD. A second real remoteScript must not enter.
    const paused = join(root, 'cleanup-paused');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = update-ref ] && [ -n "$PAUSE_CLEANUP" ]; then\n    "${realGit}" "$@" || exit $?\n    echo "$PPID $$" > "$PAUSE_CLEANUP"\n    while :; do sleep 1; done\n  fi\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
    const first = spawn('sh', ['-s'], { env: { ...env, PAUSE_CLEANUP: paused }, stdio: ['pipe', 'pipe', 'pipe'] });
    let firstOut = ''; let firstErr = '';
    first.stdout.on('data', (data) => { firstOut += data; });
    first.stderr.on('data', (data) => { firstErr += data; });
    const exited = new Promise<void>((resolve) => first.on('close', () => resolve()));
    first.stdin.end(script);
    try {
      const deadline = Date.now() + 20_000;
      while (!existsSync(paused) && first.exitCode === null && Date.now() < deadline) await Bun.sleep(25);
      expect(existsSync(paused)).toBe(true);
      const [worker, git] = readFileSync(paused, 'utf8').trim().split(' ').map(Number);
      expect(worker).toBeGreaterThan(1); expect(git).toBeGreaterThan(1);
      const concurrent = spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', env, timeout: 15000 });
      expect(concurrent.stdout).not.toContain('GATE_RAN');
      expect(concurrent.stderr).toContain('__GATE_REMOTE_BUSY=');
      expect(firstOut).not.toContain('GATE_RAN');
      // Crash the worker mid-cleanup, including the held git subprocess. The supervisor
      // and slot lock must release so a fresh invocation can recover the same checkout.
      process.kill(worker!, 'SIGKILL');
      try { process.kill(git!, 'SIGKILL'); } catch { /* already reaped */ }
      await exited;
      expect(firstOut).not.toContain('GATE_RAN');
    } finally {
      if (first.exitCode === null) first.kill('SIGTERM');
    }
    // A killed wrapper's short-lived sleep may briefly inherit the slot descriptor.
    await Bun.sleep(1500);
    const result = spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', env, timeout: 30000 });
    if (!result.stdout.includes('GATE_RAN')) throw new Error(`retry rc=${result.status} stderr=${result.stderr} first=${firstErr}`);
    expect(result.stderr).not.toContain('GATE_REMOTE_INFRA');
    expect(result.stdout).toContain('GATE_RAN');
    expect(readFileSync(join(slot, '.git/HEAD'), 'utf8').trim()).toBe(live);
    expect(existsSync(join(slot, 'stale-slot-output'))).toBe(false);
    expect(run('git', ['-C', slot, 'rev-parse', 'refs/elanous/gate/' + live])).toBe(live);
    expect(run('git', ['-C', slot, 'for-each-ref', '--format=%(refname)', 'refs/heads/dangling'])).toBe('');
    expect(run('git', ['-C', slot, 'for-each-ref', '--format=%(refname)', 'refs/elanous/gate/stale', 'refs/remotes/origin/stale'])).toBe('');
    const again = spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', env, timeout: 30000 });
    expect(again.stderr).not.toContain('GATE_REMOTE_INFRA');
    expect(again.stdout).toContain('GATE_RAN');
    expect(run('git', ['-C', slot, 'rev-parse', 'refs/elanous/gate/' + live])).toBe(live);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
