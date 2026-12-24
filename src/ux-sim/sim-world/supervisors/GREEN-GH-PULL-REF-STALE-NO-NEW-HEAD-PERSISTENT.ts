import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { loadInterRoundPolicy, REVIEW_INTER_ROUND_POLICY_FILE } from '../../../kit/review-loop/inter-round.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const old = 'da90ea29'.padEnd(40, '0'), fresh = '2b730fea'.padEnd(40, '0'), pr = '43630';
const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-GH-PULL-REF-STALE-NO-NEW-HEAD-PERSISTENT', title: 'Persistently mismatched PR waits and refuses stale review reuse', async run(ctx) {
  const root = join(ctx.universeRoot, 'persistent'), dir = join(root, 'review-results'); mkdirSync(dir, { recursive: true });
  const previous = process.env.ELANOUS_STATE_DIR, previousPolicy = process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY;
  const policy = join(root, 'policy.yaml'); writeFileSync(policy, readFileSync(REVIEW_INTER_ROUND_POLICY_FILE));
  const delay = loadInterRoundPolicy(policy).headRetryMs;
  if (delay <= 0) return simWorldFailure('fixture policy must specify a positive head retry delay');
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY = policy;
  try {
    writeFileSync(join(dir, `baseline-${pr}-${old.slice(0, 12)}.json`), JSON.stringify({ pr, reviewed: true, headCommit: old, verdict: 'fail', mustFix: ['x.ts:1 stale result'], shouldFix: [], reviewInputChars: 100000, reviewDurationMs: 3000 }));
    const h = harness({ review: { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] } });
    let reads = 0, mismatchedAt = 0, retriedAt = 0, pullReads = 0, branchReads = 0, remote = '';
    const gh = h.deps.gh;
    h.deps.gh = (args, timeout) => {
      if (args[0] === 'api' && args[1]?.includes('/compare/')) {
        if (args.includes('Accept: application/vnd.github.diff')) return ok('diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+fresh\n');
        return ok(JSON.stringify({ status: 'ahead', merge_base_commit: { sha: old }, ahead_by: 1, commits: [{ sha: fresh, parents: [{ sha: old }] }] }));
      }
      const result = gh(args, timeout);
      if (!args.at(-1)?.includes('headRefOid')) return result;
      reads++; if (reads === 2) retriedAt = performance.now();
      const meta = JSON.parse(result.stdout); if (meta.url) remote = meta.url.split('/pull/')[0] + '.git';
      return ok(JSON.stringify({ ...meta, headRefOid: old }));
    };
    h.deps.git = args => {
      if (args.join(' ') === `ls-remote origin refs/pull/${pr}/head`) { pullReads++; return ok(`${old}\trefs/pull/${pr}/head\n`); }
      if (args[0] === 'ls-remote' && args[2] === 'refs/heads/feature/review' && (args[1] === remote || args[1] === 'origin')) {
        branchReads++; if (branchReads === 1) mismatchedAt = performance.now();
        return ok(`${fresh}\trefs/heads/feature/review\n`);
      }
      return { status: 1, stdout: '', stderr: 'No local history' };
    };
    const outcome = await runSelfReviewCliCommand([pr], { ...OPTS, json: true, sinceReview: 'baseline', noContextPack: true }, h.deps);
    const elapsed = retriedAt - mismatchedAt, result = outcome.results[0];
    if (!mismatchedAt || !retriedAt || elapsed < delay) return simWorldFailure(`persistent-retry-delay: elapsed ${elapsed}ms, required ${delay}ms; reads=${reads}, branchReads=${branchReads}`);
    if (outcome.failed !== 1 || h.reviewInputs.length !== 0 || result?.refusal !== 'stale-head' || result?.retryable !== true) return simWorldFailure(`persistent-stale-refusal: ${JSON.stringify({ result, calls: h.reviewInputs.length, pullReads })}`);
    return { ok: true };
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    if (previousPolicy === undefined) delete process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY; else process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY = previousPolicy;
  }
} }];
