import { deepStrictEqual, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

const baseline = '0123456789abcdef0123456789abcdef01234567';
const head = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const main = 'aaaabbbbccccddddeeeeffff0000111122223333';
const savedName = 'baseline-5502-0123456789ab.json';
const deltaCompare = 'repos/acme/widgets/compare/0123456789abcdef0123456789abcdef01234567...bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const fullCompare = 'repos/acme/widgets/compare/aaaabbbbccccddddeeeeffff0000111122223333...bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const deltaDiff = 'diff --git a/src/widget.ts b/src/widget.ts\n--- a/src/widget.ts\n+++ b/src/widget.ts\n@@ -1 +1 @@\n-broken\n+fixed\n';
const fullDiff = 'diff --git a/src/widget.ts b/src/widget.ts\n--- a/src/widget.ts\n+++ b/src/widget.ts\n@@ -1 +1 @@\n-original\n+fixed\n';
const success = (stdout: string) => ({ status: 0, stdout, stderr: '' });
const unavailable = { status: 1, stdout: '', stderr: 'Simulated unavailable response' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SELF-REVIEW-DELTA-REPO-UNAVAILABLE',
  title: 'Pin and save fresh self-reviews from linked worktrees',
  async run(ctx) {
    const priorConfig = getElanousConfigDirOverride();
    const priorConfigSource = getElanousConfigDirOverrideSource();
    try {
      const repo = join(ctx.universeRoot, 'seats', 'OP');
      const worktree = join(repo, '.claude', 'wt', 'review');
      const git = (args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
      mkdirSync(repo, { recursive: true });
      git(['init', '-q', '-b', 'main']);
      git(['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false',
        'commit', '-q', '--allow-empty', '-m', 'Initial commit']);
      git(['remote', 'add', 'origin', 'git@github.com:acme/widgets.git']);
      git(['worktree', 'add', '-q', '-b', 'review', worktree]);

      for (const mode of ['ahead', 'diverged'] as const) {
        const state = join(ctx.universeRoot, mode);
        const results = join(state, 'review-results');
        setElanousConfigDir(state);
        mkdirSync(results, { recursive: true });
        writeFileSync(join(results, savedName), JSON.stringify({
          pr: '5502', headCommit: baseline, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'],
          reviewInputChars: 100_000, reviewDurationMs: 60_000,
        }));

        const h = harness({ headOwner: 'acme', headRepoName: 'widgets', prUrl: 'https://github.com/acme/widgets/pull/5502',
          baseRefOid: main, review: { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] } });
        const defaultGh = h.deps.gh;
        const compareCalls: string[] = [];
        let originReads = 0;
        let headMissPending = false;
        let headMisses = 0;
        h.deps.reviewRepositoryPath = worktree;
        h.deps.git = (args) => {
          if (args[0] === 'ls-remote') return { status: 0, stdout: `${head}\trefs/heads/feature/review\n`, stderr: '' };
          if (!args.includes('get-url')) return unavailable;
          originReads++;
          return success(execFileSync('git', args, { cwd: worktree, encoding: 'utf8' }));
        };
        h.deps.gh = (args, timeout) => {
          const fields = args[args.indexOf('--json') + 1];
          if (args[1] === 'view' && fields?.includes('headRefOid')) {
            if (headMissPending) {
              headMissPending = false;
              headMisses++;
              return success('{"headRefOid":"bbbbbbbbbbbb"}');
            }
            return success(JSON.stringify({ ...JSON.parse(defaultGh(args, timeout).stdout), headRefOid: head }));
          }
          if (mode === 'ahead' && args[1] === 'view' && fields?.includes('baseRefOid')) return unavailable;
          if (args[0] === 'api' && args[1]?.includes('/compare/')) {
            const path = args[1];
            compareCalls.push(path);
            if (args.includes('Accept: application/vnd.github.diff')) {
              if (mode === 'ahead' && path === deltaCompare) return success(deltaDiff);
              if (mode === 'diverged' && path === fullCompare) return success(fullDiff);
              return unavailable;
            }
            if (path !== deltaCompare) return unavailable;
            if (mode === 'diverged') return success(JSON.stringify({ status: 'diverged', merge_base_commit: { sha: main } }));
            headMissPending = true;
            return success(JSON.stringify({ status: 'ahead', merge_base_commit: { sha: baseline },
              ahead_by: 1, commits: [{ sha: head, parents: [{ sha: baseline }] }] }));
          }
          if (args[1] === 'diff') return unavailable;
          return defaultGh(args, timeout);
        };

        const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, sinceReview: 'baseline', save: 'fresh' }, h.deps);
        const row = outcome.results[0];
        const reasonLines = h.out.filter(line => line.includes('saved-review-head-not-ancestor'));
        ctx.recorder.event('self-review.worktree', { mode, compareCalls, originReads, headMisses, reasonLines, errors: h.errs,
          head: row?.headCommit, source: row?.diffSource, outcome: row?.deltaOutcome });
        deepStrictEqual(outcome.failed, 0, JSON.stringify({ mode, row, errors: h.errs }));
        deepStrictEqual(outcome.results.length, 1);
        const expected = {
          pr: '5502', headCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          currentHeadCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', diffSource: 'sha-pinned',
          diffBaseCommit: mode === 'ahead' ? '0123456789abcdef0123456789abcdef01234567' : 'aaaabbbbccccddddeeeeffff0000111122223333',
          stale: false, reviewed: true, verdict: 'pass', mustFix: [],
          deltaOutcome: mode === 'ahead' ? 'reviewed' : 'healed-full-review',
        };
        const saved = JSON.parse(readFileSync(join(results, 'fresh-5502-bbbbbbbbbbbb.json'), 'utf8'));
        for (const actual of [row, saved]) {
          deepStrictEqual(Object.fromEntries(Object.keys(expected).map(key => [key, actual?.[key]])), expected, mode);
        }
        deepStrictEqual(h.reviewInputs.length, 1);
        ok(h.reviewInputs[0]?.prDiff.includes(mode === 'ahead' ? '-broken\n+fixed' : '-original\n+fixed'), mode);
        deepStrictEqual(reasonLines.length, mode === 'ahead' ? 0 : 1);
        ok(compareCalls.includes(deltaCompare), mode);
        if (mode === 'ahead') {
          ok(originReads > 0);
          deepStrictEqual(headMisses, 1);
        } else {
          deepStrictEqual(row?.deltaHeal, {
            cause: 'saved-review-head-not-ancestor', prescription: 'full-review-once', result: 'verdict-pass',
          });
        }
      }
      return { ok: true };
    } finally {
      if (priorConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(priorConfig, priorConfigSource);
    }
  },
}];
