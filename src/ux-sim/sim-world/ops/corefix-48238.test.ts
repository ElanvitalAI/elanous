import { expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { prepareRemote, remotePrepareScript, type Exec } from '../../../../scripts/release-loop/prepare-remote.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './corefix-48238.js';
import { simWorldScenarios as repeatedErrors } from '../supervisors/prepare-same-error-stops.js';

test('failed remote build retries on the next host, recovers, and preserves install output', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'corefix-48238-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('build marker is transport-only and does not pollute the captured log or stdout', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-marker-'));
  try {
    const script = remotePrepareScript({ mirror: root, sha: 'a'.repeat(40), version: '0.4.18' });
    const r = spawnSync('bash', ['-s'], { cwd: root, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root },
      input: `git() { if [ "$3 $4" = "worktree add" ]; then mkdir -p "$D/src"; echo 1.0 > "$D/src/.bun-version"; fi; }\nbun() { if [ "$1" = --version ]; then echo 1.0; elif [ "$1" = install ]; then echo install-output; else echo build-output; return 17; fi; }\n${script}` });
    const dir = /PREPARE_REMOTE_DIR=(\S+)/u.exec(r.stdout)?.[1];
    expect(r.status).toBe(17);
    expect(r.stderr).toContain('PREPARE_REMOTE_BUILD_STARTED=1');
    expect(r.stdout).not.toContain('PREPARE_REMOTE_BUILD_STARTED=1');
    expect(readFileSync(join(dir!, 'full.log'), 'utf8')).toBe('PREPARE_REMOTE_BUN=1.0\ninstall-output\nbuild-output\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('repeated install errors from the real remote script retain both logs and stop before a third host', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-install-'));
  try {
    const messages: string[] = [];
    const exec: Exec = (cmd, args, input) => {
      if (cmd === 'ssh' && input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'ssh' && input) {
        const r = spawnSync('bash', ['-s'], { cwd: root, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root },
          input: `git() { if [ "$3 $4" = "worktree add" ]; then mkdir -p "$D/src"; echo 1.0 > "$D/src/.bun-version"; fi; }\nbun() { if [ "$1" = --version ]; then echo 1.0; return 0; fi; echo 'error: install failed' >&2; return 17; }\n${input}` });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      }
      if (cmd === 'rsync') {
        copyFileSync(args.at(-2)!.split(':').slice(1).join(':'), args.at(-1)!);
        return { status: 0, stdout: '', stderr: '' };
      }
      throw new Error(`unexpected ${cmd}`);
    };
    const result = prepareRemote({ version: '0.4.18', sha: 'a'.repeat(40), out: join(root, 'out'), hosts: ['h1', 'h2', 'h3'], mirror: root, exec, log: line => messages.push(line) });
    expect(result.ok).toBe(false);
    expect(result.attempts.map(a => a.host)).toEqual(['h1', 'h2']);
    expect(result.attempts.map(a => a.outcome)).toEqual(['prepare-failed', 'prepare-failed']);
    expect(result.attempts.every(a => /log=.+\/full\.log$/u.test(a.detail))).toBe(true);
    const logs = result.attempts.map(a => /log=(.+)$/u.exec(a.detail)![1]!);
    expect(new Set(logs).size).toBe(2);
    expect(logs.map(file => readFileSync(file, 'utf8').includes('error: install failed'))).toEqual([true, true]);
    expect(messages.some(line => line.includes('repeated error: error: install failed'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('install output cannot impersonate the build-start marker', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-marker-output-'));
  try {
    const exec: Exec = (cmd, args, input) => {
      if (cmd === 'ssh' && input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'ssh' && input) {
        const r = spawnSync('bash', ['-s'], { cwd: root, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root },
          input: `git() { if [ "$3 $4" = "worktree add" ]; then mkdir -p "$D/src"; fi; }\nbun() { echo PREPARE_REMOTE_BUILD_STARTED=1; echo 'error: install failed'; return 17; }\n${input}` });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      }
      if (cmd === 'rsync') { copyFileSync(args.at(-2)!.split(':').slice(1).join(':'), args.at(-1)!); return { status: 0, stdout: '', stderr: '' }; }
      throw new Error(`unexpected ${cmd}`);
    };
    const result = prepareRemote({ version: '0.4.18', sha: 'a'.repeat(40), out: join(root, 'out'), hosts: ['h1', 'h2', 'h3'], mirror: root, exec, log: () => {} });
    expect(result.ok).toBe(false);
    expect(result.attempts.map(a => a.host)).toEqual(['h1', 'h2']);
    expect(result.attempts.map(a => a.outcome)).toEqual(['prepare-failed', 'prepare-failed']);
    expect(result.attempts.map(a => readFileSync(/log=(.+)$/u.exec(a.detail)![1]!, 'utf8'))).toEqual([
      'PREPARE_REMOTE_BUILD_STARTED=1\nerror: install failed\n',
      'PREPARE_REMOTE_BUILD_STARTED=1\nerror: install failed\n',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('post-build Nexus health failures retain logs on both hosts', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-nexus-'));
  try {
    const exec: Exec = (cmd, args, input) => {
      if (cmd === 'ssh' && input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'ssh' && input) {
        const r = spawnSync('bash', ['-s'], { cwd: root, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root, HOST_ID: args[4]! },
          input: `git() { if [ "$3 $4" = "worktree add" ]; then mkdir -p "$D/src"; echo 1.0 > "$D/src/.bun-version"; fi; }\nbun() { if [ "$1" = --version ]; then echo 1.0; elif [ "$1" = install ]; then :; else echo "A158 Nexus: health failed on $HOST_ID" >&2; return 17; fi; }\n${input}` });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      }
      if (cmd === 'rsync') { copyFileSync(args.at(-2)!.split(':').slice(1).join(':'), args.at(-1)!); return { status: 0, stdout: '', stderr: '' }; }
      throw new Error(`unexpected ${cmd}`);
    };
    const result = prepareRemote({ version: '0.4.18', sha: 'a'.repeat(40), out: join(root, 'out'), hosts: ['h1', 'h2'], mirror: root, exec, log: () => {} });
    expect(result.ok).toBe(false);
    expect(result.attempts.map(a => a.host)).toEqual(['h1', 'h2']);
    expect(result.attempts.map(a => a.outcome)).toEqual(['prepare-failed', 'prepare-failed']);
    const paths = result.attempts.map(a => /log=(.+)$/u.exec(a.detail)![1]!);
    expect(new Set(paths).size).toBe(2);
    expect(paths.map(path => readFileSync(path, 'utf8').includes('A158 Nexus: health failed'))).toEqual([true, true]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a started build with an unavailable failure log still advances to another host', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-missing-log-'));
  try {
    const visited: string[] = [];
    const exec: Exec = (cmd, args, input) => {
      if (cmd === 'ssh' && input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'ssh') {
        visited.push(args[4]!);
        return { status: 17, stdout: 'PREPARE_REMOTE_DIR=/remote/run\n', stderr: 'PREPARE_REMOTE_BUILD_STARTED=1\n' };
      }
      if (cmd === 'rsync') return { status: 1, stdout: '', stderr: 'unavailable' };
      throw new Error(`unexpected ${cmd}`);
    };
    const result = prepareRemote({ version: '0.4.18', sha: 'a'.repeat(40), out: join(root, 'out'), hosts: ['h1', 'h2'], mirror: '/mirror', exec, log: () => {} });
    expect(result.ok).toBe(false);
    expect(visited).toEqual(['h1', 'h2']);
    expect(result.attempts.map(a => a.outcome)).toEqual(['prepare-failed', 'prepare-failed']);
    expect(result.attempts.every(a => a.detail.includes('full.log unavailable, transcript='))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a pre-build failure and subsequent build failures retry across hosts with all logs retained', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-mixed-phases-'));
  try {
    const visited: string[] = [];
    const exec: Exec = (cmd, args, input) => {
      if (cmd === 'ssh' && input?.includes('worktree remove')) return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'ssh' && input) {
        const host = args[4]!;
        visited.push(host);
        const r = spawnSync('bash', ['-s'], { cwd: root, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root, HOST_ID: host },
          input: `git() { if [ "$3 $4" = "worktree add" ]; then mkdir -p "$D/src"; echo 1.0 > "$D/src/.bun-version"; fi; }\nbun() { if [ "$1" = --version ]; then echo 1.0; return 0; fi; if [ "$1" = install ]; then if [ "$HOST_ID" = h1 ]; then echo 'error: install broken' >&2; return 17; fi; echo install-ok; return 0; fi; echo 'error: build broken' >&2; return 18; }\n${input}` });
        return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      }
      if (cmd === 'rsync') {
        copyFileSync(args.at(-2)!.split(':').slice(1).join(':'), args.at(-1)!);
        return { status: 0, stdout: '', stderr: '' };
      }
      throw new Error(`unexpected ${cmd}`);
    };
    const result = prepareRemote({ version: '0.4.18', sha: 'a'.repeat(40), out: join(root, 'out'), hosts: ['h1', 'h2', 'h3'], mirror: root, exec, log: () => {} });
    expect(result.ok).toBe(false);
    expect(visited).toEqual(['h1', 'h2', 'h3']);
    expect(result.attempts.map(a => a.outcome)).toEqual(['prepare-failed', 'prepare-failed', 'prepare-failed']);
    const logs = result.attempts.map(a => readFileSync(/log=(.+)$/u.exec(a.detail)![1]!, 'utf8'));
    expect(logs[0]).toContain('error: install broken');
    expect(logs[1]).toContain('install-ok\nerror: build broken');
    expect(logs[2]).toContain('install-ok\nerror: build broken');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('repeated pre-build prepare errors stop retries without hiding infrastructure failures', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'prepare-repeated-'));
  try {
    const result = await repeatedErrors[0]!.run({ universeRoot, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
