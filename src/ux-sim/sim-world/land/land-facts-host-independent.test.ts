import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectGitFacts } from '../../../land-graph/decide-facts-worker.js';
import { simWorldScenarios } from './land-facts-host-independent.js';
import { collectFactsAtHq, toDecideFacts, factsInputFingerprint, type CollectedPrFacts } from '../../../land-graph/decide-fanout.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';

test('HQ reduce uses worker paths rather than the HQ PR snapshot', () => {
  const pr: PrInfo = { number: 1, head: 'head', base: 'main', draft: false, state: 'OPEN', title: '', author: '', files: ['stale.txt'] };
  const worker: CollectedPrFacts = { schema: 1, pr: 1, head: 'head', mainSha: 'main', fp: 'fp', receipt: null, olderReceiptHead: null, focused: null, hold: null, security: [], collectedAt: '', git: { files: ['docs/fresh.md'] } };
  const deps = { receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [] };
  const ctx = { mainSha: 'main', fp: 'fp', hold: null, basePr: null, now: new Date(0), reviewHoldOf: () => null };
  const collected = collectFactsAtHq(worker, pr, deps, ctx);
  expect(toDecideFacts(collected, { pr, hold: null, basePr: null, landedBefore: false }).pr.files).toEqual(['docs/fresh.md']);
});

test('git-only worker and HQ reduce agree with inline decision', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-facts-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('stacked PR collects only its actual base changes', () => {
  const repo = mkdtempSync(join(tmpdir(), 'land-stacked-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    const mainSha = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'parent.ts'), 'code'); git('add', '.'); git('commit', '-qm', 'parent');
    const base = git('rev-parse', 'HEAD');
    mkdirSync(join(repo, 'docs')); writeFileSync(join(repo, 'docs', 'child.md'), 'doc'); git('add', '.'); git('commit', '-qm', 'child');
    const head = git('rev-parse', 'HEAD');
    const input = { pr: 1, head, fp: 'fp', mainSha, base };
    expect(collectGitFacts(input, repo).git?.files).toEqual(['docs/child.md']);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('git NUL output preserves leading space in first path', () => {
  const repo = mkdtempSync(join(tmpdir(), 'land-space-'));
  try {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'base'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    const mainSha = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, ' leading.txt'), 'change'); git('add', '.'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD');
    expect(collectGitFacts({ pr: 1, head, fp: 'fp', mainSha }, repo).git?.files).toEqual([' leading.txt']);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});


test('remote base fetch uses upstream rather than a stale local branch', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-upstream-'));
  try {
    const upstream = join(root, 'upstream');
    const worker = join(root, 'worker');
    mkdirSync(upstream);
    const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(upstream, 'init', '-qb', 'main'); git(upstream, 'config', 'user.name', 'Sim'); git(upstream, 'config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(upstream, 'base'), 'base'); git(upstream, 'add', '.'); git(upstream, 'commit', '-qm', 'base');
    const mainSha = git(upstream, 'rev-parse', 'HEAD');
    git(upstream, 'branch', 'parent');
    git(root, 'clone', '-q', upstream, worker); git(worker, 'branch', 'parent', mainSha);
    git(upstream, 'checkout', '-q', 'parent');
    writeFileSync(join(upstream, 'parent.ts'), 'code'); git(upstream, 'add', '.'); git(upstream, 'commit', '-qm', 'parent');
    git(upstream, 'checkout', '-qb', 'child');
    mkdirSync(join(upstream, 'docs')); writeFileSync(join(upstream, 'docs', 'child.md'), 'doc'); git(upstream, 'add', '.'); git(upstream, 'commit', '-qm', 'child');
    const head = git(upstream, 'rev-parse', 'HEAD');
    git(worker, 'fetch', '-q', upstream, 'refs/heads/child');
    expect(collectGitFacts({ pr: 1, head, fp: 'fp', mainSha, base: 'parent' }, worker, upstream).git?.files).toEqual(['docs/child.md']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('base commit movement invalidates the facts fingerprint', () => {
  const pr = { number: 1, head: 'child', base: 'parent' };
  const input = { pr, mainSha: 'main', metaHash: '', receiptFp: '', holdFp: '' };
  expect(factsInputFingerprint({ ...input, baseSha: 'parent-before' }))
    .not.toBe(factsInputFingerprint({ ...input, baseSha: 'parent-after' }));
});
