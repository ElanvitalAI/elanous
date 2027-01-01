import { deepStrictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-5F91021410A86571C9EA-PROOF',
  title: 'A diverged saved review runs once in full with its current reason',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(ctx.universeRoot);
      const dir = join(ctx.universeRoot, 'review-results');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'baseline-5502-0123456789ab.json'), JSON.stringify({
        pr: '5502', headCommit: '0123456789abcdef0123456789abcdef01234567', reviewed: true,
        verdict: 'fail', mustFix: ['Prior finding'], reviewInputChars: 100000, reviewDurationMs: 60000,
      }));
      const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] } });
      const base = h.deps.gh;
      const compares: string[] = [];
      h.deps.reviewGitRun = () => ({ status: 1, stdout: '', stderr: 'fixture commits unavailable' });
      h.deps.gh = (args, timeout) => {
        if (args[0] === 'api' && args[1]?.includes('/compare/')) {
          compares.push(args[1]);
          if (args.includes('Accept: application/vnd.github.diff')) return { status: 0, stdout: 'diff --git a/src/x.ts b/src/x.ts\n+whole PR\n', stderr: '' };
          return { status: 0, stdout: JSON.stringify({ status: 'diverged', merge_base_commit: { sha: 'ffffffffffffffffffffffffffffffffffffffff' }, ahead_by: 1 }), stderr: '' };
        }
        const result = base(args, timeout);
        if (args[0] === 'pr' && args[1] === 'view' && result.status === 0 && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
          return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }) };
        }
        return result;
      };
      h.deps.git = (args) => args[0] === 'ls-remote'
        ? { status: 0, stdout: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\trefs/heads/feature/review\n', stderr: '' }
        : { status: 1, stdout: '', stderr: 'fixture git unavailable' };
      const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, sinceReview: 'baseline' }, h.deps);
      const reasons = h.out.filter(line => line.includes('saved-review-head-not-ancestor'));
      ctx.recorder.event('review.diverged', { compares, reasons, failed: outcome.failed, result: outcome.results[0], reviewCount: h.reviewInputs.length });
      deepStrictEqual(compares[0], 'repos/joosung80/elanous-agent/compare/0123456789abcdef0123456789abcdef01234567...bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
      deepStrictEqual(reasons, ['PR 5502: 저장 head로 비교할 수 없어 전체 리뷰로 전환합니다 (saved-review-head-not-ancestor).']);
      deepStrictEqual(outcome.failed, 0);
      deepStrictEqual(outcome.results[0]?.reviewed, true);
      deepStrictEqual(outcome.results[0]?.verdict, 'pass');
      deepStrictEqual(h.reviewInputs.length, 1);
      deepStrictEqual(h.reviewInputs[0]?.prDiff.includes('+whole PR'), true);
      // Mutate only the external call recording in an isolated copy of the real test.
      // Without the landed compare assertion this injected bad record would pass.
      const src = resolve(import.meta.dir, '../../..');
      const original = readFileSync(join(src, 'kit/review-loop/since-review-worktree.test.ts'), 'utf8');
      const marker = 'seen.compare.push(args[1]!);';
      deepStrictEqual(original.split(marker).length, 2);
      const mutant = original.replace(marker, "seen.compare.push('synthetic-wrong-compare');")
        .replaceAll('../../agent-substrate/', `${src}/agent-substrate/`);
      const mutantPath = join(ctx.universeRoot, 'compare-mutation.test.ts');
      writeFileSync(mutantPath, mutant);
      const check = spawnSync(process.execPath, ['test', mutantPath, '--test-name-pattern', 'E1: a saved review'], {
        encoding: 'utf8', timeout: 60000, env: { ...process.env, TMPDIR: ctx.universeRoot },
      });
      const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
      ctx.recorder.event('review.test-mutation', { status: check.status, signal: check.signal, error: check.error?.message, output });
      deepStrictEqual(check.status, 1);
      deepStrictEqual(output.includes('synthetic-wrong-compare'), true);
      deepStrictEqual(output.includes('expect(received).toBe(expected)'), true);
      return { ok: true };
    } finally {
      if (previous === undefined) resetElanousConfigDir(); else setElanousConfigDir(previous, source);
    }
  },
}];
