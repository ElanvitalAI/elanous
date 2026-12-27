import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';
import { exerciseGuard, exerciseSameLineCombine } from '../../ux-sim/sim-world/ops/smart-merge-revert-guard.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { revertSuspect, carriedAdditions } from './revert-suspect.js';

test('49003: lost PR assertion is refused before push', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseGuard(root, 'case', 'expect(value).toBe(oldValue);', 'expect(value).toBe(prValue);', 'expect(value).toBe(mainValue);', 'expect(value).toBe(mainValue);');
    expect(JSON.stringify(r.verification)).toContain('revert-suspect');
    expect(r.remoteHead).toBe(r.head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unrelated occurrence of added value does not count as preserving its assertion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseGuard(
      root,
      'unrelated',
      'const actual = prValue;\nexpect(value).toBe(oldValue);',
      'const actual = prValue;\nexpect(value).toBe(prValue);',
      'const actual = prValue;\nexpect(value).toBe(mainValue);',
      'const actual = prValue;\nexpect(value).toBe(mainValue);',
    );
    expect(JSON.stringify(r.verification)).toContain('revert-suspect');
    expect(r.remoteHead).toBe(r.head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a single main-added line lost by the resolution is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseGuard(root, 'case', 'oldValue();', 'prValue();', 'mainValue();', 'prValue();');
    expect(JSON.stringify(r.verification)).toContain('revert-suspect');
    expect(r.remoteHead).toBe(r.head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('50407: both additions joined on one line pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseGuard(root, 'case', 'oldValue();', 'prValue();', 'mainValue();', 'prValue(); mainValue();');
    expect(JSON.stringify(r.verification)).toContain('"verdict":"green"');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('same-line independent changes combined in real merge path pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseSameLineCombine({ universeRoot: root } as SimWorldScenarioContext, 'combine', 'const x = 2; // 설명');
    expect(r.result.outcome).toBe('merged');
    expect(r.remoteHead).not.toBe(r.head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('same-line combination that drops main addition in real merge path is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const r = await exerciseSameLineCombine({ universeRoot: root } as SimWorldScenarioContext, 'drop-main', 'const x = 2; // dropped');
    expect(r.result.outcome).not.toBe('merged');
    expect(r.result.detail).toContain('revert-suspect');
    expect(r.remoteHead).toBe(r.head);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('skipped (lockfile/generated/restored) files are not flagged by revertSuspect', () => {
  const root = mkdtempSync(join(tmpdir(), 'revert-suspect-'));
  try {
    const git: GitRun = (args) => {
      try {
        const stdout = execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }, stdio: ['ignore', 'pipe', 'pipe'] });
        return { status: 0, stdout, stderr: '' };
      } catch (e: unknown) {
        const err = e as { status?: number; stdout?: string; stderr?: string };
        return { status: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
      }
    };
    git(['init', '-q', '-b', 'main']);
    writeFileSync(join(root, 'bun.lock'), 'lock v0\n');
    git(['add', '-A']); git(['commit', '-q', '-m', 'base']);
    const base = git(['rev-parse', 'HEAD']).stdout.trim();
    git(['checkout', '-q', '-b', 'pr']);
    writeFileSync(join(root, 'bun.lock'), 'lock pr\n');
    git(['add', '-A']); git(['commit', '-q', '-m', 'pr']);
    const pr = git(['rev-parse', 'HEAD']).stdout.trim();
    git(['checkout', '-q', 'main']);
    writeFileSync(join(root, 'bun.lock'), 'lock main\n');
    git(['add', '-A']); git(['commit', '-q', '-m', 'main']);
    const main = git(['rev-parse', 'HEAD']).stdout.trim();
    expect(revertSuspect(git, base, pr, main, main)).toEqual(['bun.lock: lock pr']);
    expect(revertSuspect(git, base, pr, main, main, ['bun.lock'])).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a rewritten line is carried only by a version of itself', () => {
  const patch = "--- a/f\n+++ b/f\n@@ -1 +1 @@\n-call(one)\n+call(one, two)\n@@ -4,2 +4 @@\n-keep(a, b)\n-x\n+keep(a)\n";
  expect([...carriedAdditions(patch, 'call(own, one, two)')]).toEqual(['call(one, two)']);
  expect([...carriedAdditions(patch, 'other[1], two')]).toEqual([]);
  expect([...carriedAdditions(patch, 'keep(a, b)')]).toEqual([]);
});
