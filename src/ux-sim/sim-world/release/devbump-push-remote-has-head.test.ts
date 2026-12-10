import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queueDevBumpOnTrain } from '../../../../scripts/release-loop/version-node.js';
import { runSimWorlds } from '../kernel.js';
import { simCli } from '../../in-process-cli.js';

test('timeout event scene runs through the isolated tree CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'devbump-cli-'));
  try {
    const result = await simCli(['--config-dir', join(root, 'config'), 'sim', 'world', 'run', 'release', '--only', 'DEVBUMP-PUSH-TIMEOUT-EVENT', '--seed', '1', '--run-id', 'timeout-event'], {
      mode: 'spawn', stateRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000,
    });
    expect({ exitCode: result.exitCode, stderr: result.stderr }).toMatchObject({ exitCode: 0 });
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', 'timeout-event', 'summary.json'), 'utf8'));
    expect(summary.scenarios.map((row: { verdict: string }) => row.verdict)).toEqual(['pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('registered release scenarios exercise the queue path', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'devbump-scenes-'));
  try {
    for (const only of ['DEVBUMP-REMOTE-HAS-HEAD', 'DEVBUMP-REMOTE-DIFFERS', 'DEVBUMP-PUSH-TIMEOUT-EVENT']) {
      for (const seed of [1, 2, 3]) {
        const summary = await runSimWorlds({ worldId: 'release', runId: `test-${only}-${seed}`, only, seed, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null });
        expect(summary.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
      }
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);

for (const mode of ['already', 'after-timeout', 'different', 'lookup-fails', 'success'] as const) {
  test(`dev-bump remote reconciliation: ${mode}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'devbump-'));
    const repo = join(root, 'repo'); const bin = join(root, 'bin'); const remote = join(root, 'remote.git');
    mkdirSync(repo); mkdirSync(bin);
    const oldPath = process.env.PATH; const oldQueue = process.env.RELEASE_DEV_BUMP_QUEUE;
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Simulation', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Simulation', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    try {
      git('init', '-q', '--bare', remote); git('init', '-q', '-b', 'bump'); git('remote', 'add', 'origin', remote);
      git('commit', '-q', '--allow-empty', '-m', 'base');
      if (mode === 'already') git('push', '-q', 'origin', 'HEAD:refs/heads/bump');
      if (mode === 'different') { git('push', '-q', 'origin', 'HEAD:refs/heads/bump'); git('commit', '-q', '--allow-empty', '-m', 'next'); }
      if (mode === 'lookup-fails') git('remote', 'set-url', 'origin', join(root, 'missing'));
      const queue = join(root, 'queue'); const calls = join(root, 'calls'); writeFileSync(queue, ''); writeFileSync(calls, '');
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      writeFileSync(join(bin, 'bun'), `#!/bin/sh\necho push >> ${JSON.stringify(calls)}\n${mode === 'after-timeout' || mode === 'success' ? `"${realGit}" push -q origin HEAD:refs/heads/bump` : ':'}\n${mode === 'success' ? 'exit 0' : 'echo ETIMEDOUT >&2; exit 1'}\n`, { mode: 0o755 });
      writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho pr >> ${JSON.stringify(calls)}\necho https://example.invalid/pull/17\n`, { mode: 0o755 });
      process.env.PATH = `${bin}:${oldPath}`; process.env.RELEASE_DEV_BUMP_QUEUE = queue;
      const result = queueDevBumpOnTrain(repo, 'bump', 'next-dev', null, 'hold failed');
      const entries = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean);
      if (mode === 'different' || mode === 'lookup-fails') {
        expect(result).toBeNull(); expect(entries).toEqual(['push']); expect(readFileSync(queue, 'utf8')).toBe('');
      } else {
        expect(result).toMatchObject({ pr: 17, queue, pushed: mode === 'success' ? 'pushed' : 'skipped-remote-has-head' });
        expect(entries).toEqual(mode === 'already' ? ['pr'] : ['push', 'pr']);
        expect(readFileSync(queue, 'utf8')).toBe('17|p0 · release dev-bump next-dev\n');
      }
    } finally {
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
      if (oldQueue === undefined) delete process.env.RELEASE_DEV_BUMP_QUEUE; else process.env.RELEASE_DEV_BUMP_QUEUE = oldQueue;
      rmSync(root, { recursive: true, force: true });
    }
  });
}
