import { expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleBranchProbeAnswer, capsuleBranchProbeScript } from './capsule-branch-probe.js';
import { shellQuote } from './index.js';

const run = (repo: string) => new Promise<{ status: number | null; stdout: string }>(resolve => {
  const child = spawn('sh', ['-c', capsuleBranchProbeScript(shellQuote(repo))], { stdio: ['ignore', 'pipe', 'ignore'] });
  let stdout = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', part => { stdout += part; });
  child.on('error', () => resolve({ status: null, stdout }));
  child.on('close', status => resolve({ status, stdout }));
});

test('real detached capsule worktree distinguishes branch denial, cleans up, and is repeatable and concurrent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-branch-'));
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main'); git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', 'base');
    const first = await run(repo);
    expect(capsuleBranchProbeAnswer(first.status, first.stdout)).toBe(true);
    const both = await Promise.all([run(repo), run(repo)]);
    expect(both.map(r => capsuleBranchProbeAnswer(r.status, r.stdout))).toEqual([true, true]);
    expect(git('for-each-ref', '--format=%(refname)', 'refs/heads')).toBe('refs/heads/main');
    expect(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree '))).toHaveLength(1);
    writeFileSync(join(repo, '.git/hooks/reference-transaction'), '#!/bin/sh\nif [ "$1" = prepared ]; then while read old new ref; do case "$ref" in refs/heads/fleet/capsule-probe-*) exit 1;; esac; done; fi\nexit 0\n', { mode: 0o700 });
    const denied = await run(repo);
    expect(capsuleBranchProbeAnswer(denied.status, denied.stdout)).toBe(false);
    expect(git('for-each-ref', '--format=%(refname)', 'refs/heads')).toBe('refs/heads/main');
    expect(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree '))).toHaveLength(1);
    expect(readFileSync(join(repo, '.git/hooks/reference-transaction'), 'utf8')).toContain('capsule-probe');
    const missing = await run(join(root, 'missing'));
    expect(capsuleBranchProbeAnswer(missing.status, missing.stdout)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a timeout, broken response or failed cleanup never becomes a capability answer', () => {
  expect(capsuleBranchProbeAnswer(null, 'yes\n')).toBeNull();
  expect(capsuleBranchProbeAnswer(1, 'no\n')).toBeNull();
  expect(capsuleBranchProbeAnswer(0, '')).toBeNull();
  expect(capsuleBranchProbeAnswer(0, 'yes\nno\n')).toBeNull();
  expect(capsuleBranchProbeAnswer(0, 'unknown\n')).toBeNull();
});
