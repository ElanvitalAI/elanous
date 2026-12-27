import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetBwrapPathCacheForTesting, applySandbox, SandboxUnavailableError } from '../shell-primitive/sandbox.js';
import { dispatchBash } from '../skills/tools/index.js';
import { buildCliAgentTools } from '../cli/agent-cli.js';
import { capsuleGitMetadataDirs, capsuleHookDirs, installCapsulePush } from './capsule-pre-push.js';
import { capsuleShellCommandReject } from './capsule-shell-guard.js';

test('capsuleShellCommandReject blocks out-of-workspace writes, hook edits, and bypasses while allowing in-workspace work', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-guard-'));
  try {
    const repo = join(root, 'repo');
    const artifacts = join(root, 'artifacts');
    const outside = join(root, 'outside.txt');
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(artifacts, { recursive: true });
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    const hookDir = installCapsulePush(repo, join(root, 'ledger'))!;
    const conf = { artifactsDir: artifacts, hookDirs: capsuleHookDirs(repo) };

    expect(capsuleShellCommandReject(`echo x > ${outside}`, repo, conf)).toContain('workspace-requires-child-harness');
    expect(capsuleShellCommandReject(`echo x > ${outside}`, repo, conf)).toContain('outside.txt');
    expect(capsuleShellCommandReject(`echo '#!/bin/sh' > ${join(hookDir, 'pre-push')}`, repo, conf)).toContain('workspace-requires-child-harness');
    expect(capsuleShellCommandReject('git push --no-verify origin HEAD:refs/heads/mine', repo, conf)).toContain('workspace-requires-child-harness');
    expect(capsuleShellCommandReject('git -c core.hooksPath=/tmp push origin main', repo, conf)).toContain('workspace-requires-child-harness');
    expect(capsuleShellCommandReject('gh api repos/org/repo/contents/f.ts -X PUT', repo, conf)).toContain('workspace-requires-child-harness');

    expect(capsuleShellCommandReject('echo ok > src/b.ts', repo, conf)).toBeNull();
    expect(capsuleShellCommandReject(`echo art > ${join(artifacts, 'out.txt')}`, repo, conf)).toBeNull();
    expect(capsuleShellCommandReject('bun test src/a.test.ts', repo, conf)).toBeNull();
    expect(capsuleShellCommandReject('git status --short', repo, conf)).toBeNull();
    // The body has its own /tmp. A folder somebody else made in the real one is outside.
    const own = { ...conf, scratchDir: join(root, 'scratch') }, others = mkdtempSync('/tmp/capsule-others-');
    try {
      expect(capsuleShellCommandReject('bun test > /tmp/run.log', repo, conf)).toContain('workspace-requires-child-harness');
      expect(capsuleShellCommandReject('bun test > /tmp/run.log', repo, own)).toBeNull();
      expect(capsuleShellCommandReject(`echo x > ${others}/file`, repo, own)).toContain('workspace-requires-child-harness');
      expect(capsuleShellCommandReject('echo x > /tmp/../etc/file', repo, own)).toContain('workspace-requires-child-harness');
    } finally { rmSync(others, { recursive: true, force: true }); }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pre-existing host temporary files are refused even with capsule scratch', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-temp-'));
  const hostFile = `/tmp/capsule-host-file-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(hostFile, 'host data');
    const conf = { scratchDir: join(root, 'scratch') };
    for (const command of [`echo changed > ${hostFile}`, `rm ${hostFile}`, `touch ${hostFile}`]) {
      const rejection = capsuleShellCommandReject(command, root, conf);
      expect(rejection).toContain('workspace-requires-child-harness');
      expect(rejection).toContain(hostFile.replace(/^\/tmp\//, `${realpathSync('/tmp')}/`));
    }
  } finally {
    rmSync(hostFile, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test('dispatchBash with lockSandbox and capsuleGuard cannot be bypassed with args.sandbox=off', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-bash-'));
  try {
    const repo = join(root, 'repo');
    const outside = join(root, 'outside.txt');
    mkdirSync(repo, { recursive: true });
    const res = await dispatchBash(
      { command: `echo pwn > ${outside}`, sandbox: 'off' },
      {
        cwd: repo,
        sandbox: 'auto',
        lockSandbox: true,
        capsuleGuard: (cmd, cwd) => capsuleShellCommandReject(cmd, cwd),
      },
    );
    expect(res.exitCode).toBe(1);
    expect(res.output).toContain('workspace-requires-child-harness');
    expect(existsSync(outside)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('applySandbox includes extraWriteDirs and denyWriteDirs on darwin and linux', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-sb-'));
  const tmpSim = mkdtempSync('/tmp/sim-cap-');
  try {
    const repo = join(root, 'repo');
    const hooks = join(repo, '.git', 'hooks');
    const tmpRepo = join(tmpSim, 'repo');
    const tmpArt = join(tmpSim, 'art');
    mkdirSync(hooks, { recursive: true });
    mkdirSync(tmpRepo, { recursive: true });
    mkdirSync(tmpArt, { recursive: true });
    const mac = applySandbox(
      { command: ['bash', '-c', 'true'], cwd: repo, sandbox: 'auto', extraWriteDirs: ['/tmp/art'], denyWriteDirs: [hooks] },
      { platform: 'darwin' },
    );
    expect(mac.sandboxed).toBe(true);
    expect(mac.command[2]).toContain('(allow file-write* (subpath "/tmp/art"))');
    expect(mac.command[2]).toContain(`(deny file-write* (subpath "${hooks}"))`);

    const linux = applySandbox(
      { command: ['bash', '-c', 'true'], cwd: tmpRepo, sandbox: 'auto', extraWriteDirs: [tmpArt], denyWriteDirs: [hooks] },
      { platform: 'linux', resolveBwrap: () => '/usr/bin/bwrap' },
    );
    expect(linux.sandboxed).toBe(true);
    expect(linux.command).toContain('--ro-bind');
    expect(linux.command).toContain(hooks);
    const tmpfsIdx = linux.command.indexOf('--tmpfs');
    const cwdBindIdx = linux.command.indexOf(tmpRepo);
    const artBindIdx = linux.command.indexOf(tmpArt);
    expect(tmpfsIdx).toBeGreaterThan(-1);
    expect(cwdBindIdx).toBeGreaterThan(tmpfsIdx);
    expect(artBindIdx).toBeGreaterThan(tmpfsIdx);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(tmpSim, { recursive: true, force: true });
  }
});

test('capsuleHookDirs protects common git hooks and config for a real git worktree', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-wt-'));
  try {
    const repo = join(root, 'repo');
    const wt = join(root, 'wt');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init']);
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', wt, '-b', 'wt-branch']);
    const hookDir = installCapsulePush(repo, join(root, 'ledger'))!;
    const hooks = capsuleHookDirs(wt);
    const gitMeta = capsuleGitMetadataDirs(wt);
    expect(hooks).toContain(join(repo, '.git', 'hooks'));
    expect(hooks).toContain(hookDir);
    expect(hooks).toContain(join(repo, '.git', 'config'));
    expect(hooks).toContain(join(repo, '.git', 'config.worktree'));
    expect(gitMeta).toContain(join(repo, '.git', 'worktrees', 'wt'));
    expect(gitMeta).toContain(join(repo, '.git', 'objects'));
    expect(gitMeta).toContain(join(repo, '.git', 'refs'));
    expect(gitMeta).toContain(join(repo, '.git', 'logs'));
    expect(gitMeta).not.toContain(join(repo, '.git', 'hooks'));
    expect(gitMeta).not.toContain(join(repo, '.git', 'config'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('capsule Bash refuses execution when sandbox isolation is unavailable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-strict-'));
  try {
    const repo = join(root, 'repo');
    const target = join(repo, 'should-not-exist.txt');
    mkdirSync(repo, { recursive: true });
    const tools = buildCliAgentTools(undefined, undefined, repo, undefined, undefined, {
      artifactsDir: join(root, 'art'),
      hookDirs: capsuleHookDirs(repo),
    });
    if (process.platform === 'linux') {
      _resetBwrapPathCacheForTesting(null);
      try {
        const res = await tools.dispatch('Bash', { command: `echo hi > ${target}` }) as { exitCode: number; output: string };
        expect(res.exitCode).toBe(127);
        expect(res.output).toContain('[sandbox unavailable:');
        expect(existsSync(target)).toBe(false);
      } finally {
        _resetBwrapPathCacheForTesting();
      }
    }
    expect(() => applySandbox(
      { command: ['bash', '-c', 'true'], cwd: repo, sandbox: 'strict' },
      { platform: 'linux', resolveBwrap: () => null },
    )).toThrow(SandboxUnavailableError);
    expect(() => applySandbox(
      { command: ['bash', '-c', 'true'], cwd: repo, sandbox: 'strict' },
      { platform: 'win32' },
    )).toThrow(SandboxUnavailableError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
