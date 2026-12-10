import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveReviewCarry } from './review-carry.js';
import { compareContractShadowLanding, comparePinnedLandingHead } from './pr-land-contract-shadow.js';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
// Source: synthetic complete gate observation; counts exercise the join invariant only.
const complete = { commit: head, priorCommit: base, comparison: 'complete', candidate: 'limited',
  observedFailureCount: 2, missedFailureCount: 0, selectedTests: 12, totalTests: 40 };

test('one-line review append is eligible for receipt carry', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-append-'));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.test');
    writeFileSync(join(cwd, 'review.md'), '# Review\n');
    git('add', '.'); git('commit', '-m', 'review');
    const oldHead = git('rev-parse', 'HEAD');
    writeFileSync(join(cwd, 'review.md'), '# Review\nReviewed.\n');
    git('add', '.'); git('commit', '-m', 'append review');
    const newHead = git('rev-parse', 'HEAD');
    expect(proveReviewCarry(cwd, oldHead, newHead)).toMatchObject({ ok: true });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('review carry rejects edits, multiple lines, code, and mode changes', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'review-carry-negative-'));
  try {
    const git = (...args: string[]) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.test');
    writeFileSync(join(cwd, 'review.md'), '# Review\n');
    writeFileSync(join(cwd, 'code.ts'), 'const x = 1;\n');
    git('add', '.'); git('commit', '-m', 'base');
    const old = git('rev-parse', 'HEAD');
    for (const content of ['# Changed\n', '# Review\nOne\nTwo\n', '# Review\n', '# Review\nOne']) {
      writeFileSync(join(cwd, 'review.md'), content);
      git('add', '.'); git('commit', '--allow-empty', '-m', 'change');
      expect(proveReviewCarry(cwd, old, git('rev-parse', 'HEAD'))).toEqual({ ok: false, reason: 'carry-not-direct-main-merge' });
      git('reset', '--hard', old);
    }
    writeFileSync(join(cwd, 'review.md'), '# Review\nOne\n');
    writeFileSync(join(cwd, 'code.ts'), 'const x = 2;\n');
    git('add', '.'); git('commit', '-m', 'code');
    expect(proveReviewCarry(cwd, old, git('rev-parse', 'HEAD'))).toEqual({ ok: false, reason: 'carry-not-direct-main-merge' });
    git('reset', '--hard', old);
    writeFileSync(join(cwd, 'review.md'), '# Review\nOne\n');
    git('add', '.'); git('update-index', '--chmod=+x', 'review.md'); git('commit', '-m', 'mode');
    expect(proveReviewCarry(cwd, old, git('rev-parse', 'HEAD'))).toEqual({ ok: false, reason: 'carry-not-direct-main-merge' });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('unpinned or mismatched GitHub head cannot assert identity', () => {
  expect(comparePinnedLandingHead(head)).toBeNull();
  expect(comparePinnedLandingHead(head, base)).toBe(false);
  expect(comparePinnedLandingHead(head, head.toUpperCase())).toBe(true);
});

test('landing shadow only accepts a complete observation for the exact head and base', () => {
  expect(compareContractShadowLanding({ head, base }, [complete])).toEqual({ comparison: 'complete',
    observedFailureCount: 2, missedFailureCount: 0, selectedTests: 12, totalTests: 40 });
  expect(compareContractShadowLanding({ head, base: 'c'.repeat(40) }, [complete]).comparison).toBe('unmeasured');
  expect(compareContractShadowLanding({ head: 'd'.repeat(40), base }, [complete]).comparison).toBe('unmeasured');
  expect(compareContractShadowLanding({ head, base }, [{ ...complete, comparison: 'unmeasured' }]).comparison).toBe('unmeasured');
  expect(compareContractShadowLanding({ head, base }, [complete, complete]).comparison).toBe('unmeasured');
  expect(compareContractShadowLanding({ head, base }, [{ ...complete, missedFailureCount: null }]).comparison).toBe('unmeasured');
});

test('a full-radius candidate counts zero misses only after its sweep completes', () => {
  expect(compareContractShadowLanding({ head, base }, [{ ...complete, candidate: 'full', missedFailureCount: null }]).missedFailureCount).toBe(0);
  expect(compareContractShadowLanding({ head, base }, [{ ...complete, candidate: 'full', comparison: 'unmeasured' }]).comparison).toBe('unmeasured');
});
