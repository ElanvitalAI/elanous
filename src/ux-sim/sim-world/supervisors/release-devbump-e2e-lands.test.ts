import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main as versionNode } from '../../../../scripts/release-loop/version-node.js';
import { simCli } from '../../in-process-cli.js';

const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Simulation',
  GIT_AUTHOR_EMAIL: 'sim@example.invalid',
  GIT_COMMITTER_NAME: 'Simulation',
  GIT_COMMITTER_EMAIL: 'sim@example.invalid',
};

function setupIsolatedReleaseRepo(root: string, initialVersion = '0.4.4-dev.0'): {
  repo: string;
  remote: string;
  bin: string;
  queue: string;
  calls: string;
  configDir: string;
  cut: string;
  git: (...args: string[]) => string;
} {
  const repo = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const bin = join(root, 'bin');
  const configDir = join(root, 'config');
  const queue = join(root, 'queue');
  const calls = join(root, 'calls');
  mkdirSync(repo, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  writeFileSync(queue, '');
  writeFileSync(calls, '');
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: repo,
      env: { ...process.env, ...GIT_ENV },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git('init', '-q', '--bare', '--initial-branch=main', remote);
  git('init', '-q', '--initial-branch=main');
  git('config', 'user.name', 'Simulation');
  git('config', 'user.email', 'sim@example.invalid');
  git('remote', 'add', 'origin', remote);
  writeFileSync(join(repo, 'package.json'), `${JSON.stringify({ name: 'elanous', version: initialVersion }, null, 2)}\n`);
  writeFileSync(join(repo, 'bun.lock'), `{"workspaces":{"":{"name":"elanous","version":"${initialVersion}","dependencies":{}}}}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'cut');
  git('push', '-q', 'origin', 'main');
  const cut = git('rev-parse', 'HEAD');
  return { repo, remote, bin, queue, calls, configDir, cut, git };
}

function mainPackageVersion(repo: string, git: (...args: string[]) => string): string {
  git('fetch', 'origin', 'main');
  const raw = git('show', 'origin/main:package.json');
  return (JSON.parse(raw) as { version: string }).version;
}

test('RELEASE-DEVBUMP-E2E-LANDS-1 baseline RED: transient push ETIMEDOUT fails without retry, pregate receipt, or landing on main', () => {
  const root = mkdtempSync(join(tmpdir(), 'devbump-red-push-'));
  const saved = { ...process.env };
  try {
    const { repo, bin, queue, calls, cut, git } = setupIsolatedReleaseRepo(root);
    const pushCountFile = join(root, 'push-attempts');
    writeFileSync(pushCountFile, '0');
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(bin, 'bun'),
      `#!/bin/sh
if [ "$1" = install ]; then exit 0; fi
if [ "$2" = pr ] && [ "$3" = land ]; then
  "${realGit}" add -A && "${realGit}" -c user.name=Simulation -c user.email=sim@example.invalid commit -q -m bump || exit 2
  echo pr-land-hold-timeout >> ${JSON.stringify(calls)}
  echo ETIMEDOUT >&2
  exit 1
fi
if [ "$2" = git ] && [ "$3" = push ]; then
  n=$(cat ${JSON.stringify(pushCountFile)})
  n=$((n + 1))
  printf '%s' "$n" > ${JSON.stringify(pushCountFile)}
  echo "push-$n" >> ${JSON.stringify(calls)}
  if [ "$n" -eq 1 ]; then
    echo ETIMEDOUT >&2
    exit 1
  fi
  exec "${realGit}" push -q origin "HEAD:refs/heads/$("${realGit}" branch --show-current)"
fi
exit 0
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh
echo pr-create >> ${JSON.stringify(calls)}
echo https://example.invalid/pull/17
`,
      { mode: 0o755 },
    );
    Object.assign(process.env, {
      ...GIT_ENV,
      PATH: `${bin}:${saved.PATH ?? ''}`,
      TMPDIR: root,
      VERSION_NODE_TEST_ROOT: root,
      RELEASE_DEV_BUMP_QUEUE: queue,
    });

    const result = versionNode(['dev-bump', '--version', '0.4.4', '--cut', cut], repo);

    // Current main baseline RED: queueDevBumpOnTrain fails on the first push ETIMEDOUT without retrying or landing main.
    expect(result.outcome).toBe('error');
    expect(result.error ?? '').toContain('ETIMEDOUT');
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual(['pr-land-hold-timeout', 'push-1']);
    expect(readFileSync(pushCountFile, 'utf8')).toBe('1');
    expect(readFileSync(queue, 'utf8')).toBe('');
    expect(mainPackageVersion(repo, git)).toBe('0.4.4-dev.0');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    rmSync(root, { recursive: true, force: true });
  }
});

test('RELEASE-DEVBUMP-E2E-LANDS-1 baseline RED: queue fallback after remote push leaves main unbumped without a pregate receipt', () => {
  const root = mkdtempSync(join(tmpdir(), 'devbump-red-queue-'));
  const saved = { ...process.env };
  try {
    const { repo, bin, queue, calls, cut, git } = setupIsolatedReleaseRepo(root);
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(bin, 'bun'),
      `#!/bin/sh
if [ "$1" = install ]; then exit 0; fi
if [ "$2" = pr ] && [ "$3" = land ]; then
  "${realGit}" add -A && "${realGit}" -c user.name=Simulation -c user.email=sim@example.invalid commit -q -m bump && "${realGit}" push -q origin "HEAD:refs/heads/$("${realGit}" branch --show-current)" || exit 2
  echo pr-land-timeout-after-push >> ${JSON.stringify(calls)}
  echo ETIMEDOUT >&2
  exit 1
fi
echo "unexpected-$*" >> ${JSON.stringify(calls)}
exit 1
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh
echo pr-create >> ${JSON.stringify(calls)}
echo https://example.invalid/pull/17
`,
      { mode: 0o755 },
    );
    Object.assign(process.env, {
      ...GIT_ENV,
      PATH: `${bin}:${saved.PATH ?? ''}`,
      TMPDIR: root,
      VERSION_NODE_TEST_ROOT: root,
      RELEASE_DEV_BUMP_QUEUE: queue,
    });

    const output = versionNode(['dev-bump', '--version', '0.4.4', '--cut', cut], repo);
    const callLog = readFileSync(calls, 'utf8').trim().split('\n');
    const pregateTriggered = callLog.some(line => line.includes('pregate'));

    // Current main baseline RED: fallback returns ok with PR queued, zero pregate call/receipt, commit=null, and main still on 0.4.4-dev.0.
    expect(output).toMatchObject({
      outcome: 'ok',
      kind: 'dev-bump',
      version: '0.4.5-dev.0',
      commit: null,
      pr: 17,
      queued: queue,
      pushed: 'skipped-remote-has-head',
    });
    expect(pregateTriggered).toBe(false);
    expect(existsSync(join(root, 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN'))).toBe(false);
    expect(readFileSync(queue, 'utf8')).toBe('17|p0 · release dev-bump 0.4.5-dev.0\n');
    expect(mainPackageVersion(repo, git)).toBe('0.4.4-dev.0');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    rmSync(root, { recursive: true, force: true });
  }
});

test('RELEASE-DEVBUMP-E2E-LANDS-1 E1: out-of-condition inputs (prerelease, wrong main line, temp --config-dir CLI) preserve main behavior', async () => {
  const root = mkdtempSync(join(tmpdir(), 'devbump-e1-'));
  const saved = { ...process.env };
  try {
    const { repo, configDir, queue, cut, git } = setupIsolatedReleaseRepo(root);
    Object.assign(process.env, {
      ...GIT_ENV,
      TMPDIR: root,
      VERSION_NODE_TEST_ROOT: root,
      RELEASE_DEV_BUMP_QUEUE: queue,
    });

    const prerelease = versionNode(['dev-bump', '--version', '0.4.4-rc.1', '--cut', cut], repo);
    expect(prerelease).toEqual({
      outcome: 'ok',
      kind: 'dev-bump',
      version: '0.4.4-rc.1',
      commit: null,
      pr: null,
      skipped: 'prerelease',
    });
    expect(readFileSync(queue, 'utf8')).toBe('');
    expect(mainPackageVersion(repo, git)).toBe('0.4.4-dev.0');

    const wrongLine = versionNode(['dev-bump', '--version', '0.2.0', '--cut', cut], repo);
    expect(wrongLine.outcome).toBe('error');
    expect(wrongLine.error ?? '').toMatch(/origin\/main version 0\.4\.4-dev\.0 is not 0\.2\.0/);
    expect(readFileSync(queue, 'utf8')).toBe('');
    expect(mainPackageVersion(repo, git)).toBe('0.4.4-dev.0');

    const cli = await simCli(['--config-dir', configDir, 'release', '--help'], {
      mode: 'spawn',
      stateRoot: root,
      allowPaths: [['release']],
    });
    expect(cli.exitCode).toBe(0);
    expect(cli.stdout).toContain('Usage:');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    rmSync(root, { recursive: true, force: true });
  }
});
