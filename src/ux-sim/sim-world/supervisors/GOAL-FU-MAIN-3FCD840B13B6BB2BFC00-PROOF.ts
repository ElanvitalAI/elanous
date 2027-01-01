// One missed GitHub anchor read is retried before origin fallback.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HEAD_B, HEAD_NORMAL, OPTS, harness } from '../../../agent-substrate/self-review-cli-repo-fixture.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-3FCD840B13B6BB2BFC00-PROOF',
  title: 'Retry one GraphQL miss before the origin fallback',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-state');
    mkdirSync(join(root, 'review-results'), { recursive: true });
    writeFileSync(join(root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
      pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'], reviewInputChars: 100000, reviewDurationMs: 60000,
    }));
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    try {
      const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] } });
      const base = h.deps.gh;
      let anchors = 0, originReads = 0, originBeforeAnswer = 0, fallbackReads = 0;
      const comparisons: string[] = [];
      const events: string[] = [];
      h.deps.gh = (args, timeout) => {
        if (args[0] === 'pr' && args[1] === 'view' && (args[args.indexOf('--json') + 1] ?? '').includes('baseRefOid')) {
          anchors++;
          if (anchors === 1) {
            events.push('anchor-miss');
            return { status: 1, stdout: '', stderr: 'GraphQL: API rate limit exceeded' };
          }
        }
        if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
          comparisons.push(args[1]!);
          if (args.includes('Accept: application/vnd.github.diff')) return { status: 0, stdout: 'diff --git a/x b/x\n+change\n', stderr: '' };
          return { status: 0, stdout: JSON.stringify({ status: 'ahead', merge_base_commit: { sha: HEAD_NORMAL }, ahead_by: 1, commits: [{ sha: HEAD_B, parents: [{ sha: HEAD_NORMAL }] }] }), stderr: '' };
        }
        const result = base(args, timeout);
        if (args[0] === 'pr' && args[1] === 'view' && (args[args.indexOf('--json') + 1] ?? '').includes('baseRefOid')) {
          events.push(result.status === 0 ? 'anchor-answer' : 'anchor-miss');
        }
        if (args[0] === 'pr' && args[1] === 'view' && result.status === 0 && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
          return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
        }
        return result;
      };
      h.deps.git = args => {
        if (args.includes('remote.origin.url') || (args.includes('remote') && args.includes('get-url'))) {
          originReads++;
          if (anchors < 2) originBeforeAnswer++;
          if (args.includes('-C')) { fallbackReads++; events.push('origin-fallback'); }
          return { status: 0, stdout: 'git@github.com:acme/widgets.git\n', stderr: '' };
        }
        if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
        if (args.includes('rev-parse')) return { status: 0, stdout: '', stderr: '' };
        if (args.includes('diff')) return { status: 0, stdout: 'diff --git a/x b/x\n+change\n', stderr: '' };
        return { status: 1, stdout: '', stderr: 'not in fixture' };
      };
      h.deps.reviewGitRun = () => ({ status: 1, stdout: '', stderr: 'fixture commits unavailable' });
      h.deps.reviewRepositoryPath = root;
      const result = await runSelfReviewCliCommand(['5502'], { ...OPTS, json: true, sinceReview: 'baseline' }, h.deps);
      const observed = { retried: events[0] === 'anchor-miss' && events[1] === 'anchor-answer', originBeforeAnswer, fallbackReads, comparedOwnRepo: comparisons.some(p => p.startsWith('repos/joosung80/elanous-agent/compare/')), failed: result.failed, reviewed: result.results[0]?.reviewed, verdict: result.results[0]?.verdict };
      const expected = { retried: true, originBeforeAnswer: 0, fallbackReads: 0, comparedOwnRepo: true, failed: 0, reviewed: true, verdict: 'pass' };
      // A later, independent local-head identity check may read origin; preserve its count rather than attributing it to the anchor fallback.
      ctx.recorder.event('review.graphql-retry', { observed, expected, totalOriginReads: originReads, anchorReads: anchors, events });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        return simWorldFailure(`observed ${JSON.stringify(observed)} expected ${JSON.stringify(expected)}`, 'retry-contract-mismatch');
      }
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}];