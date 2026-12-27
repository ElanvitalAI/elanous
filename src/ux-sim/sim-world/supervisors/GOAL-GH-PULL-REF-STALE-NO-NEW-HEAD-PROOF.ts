import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-repo-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const old = 'da90ea29'.padEnd(40, '0'), fresh = '2b730fea'.padEnd(40, '0');
const pr = '43630';
const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });

async function review(root: string, race: 'stable' | 'settles' | 'persistent' | 'fork' | 'foreign' | 'missing' | 'diverged' | 'no-policy') {
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  const priorConfig = getElanousConfigDirOverride();
  const priorSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  const policy = process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY;
  if (race === 'no-policy') process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY = join(root, 'missing.yaml');
  try {
    const dir = join(root, 'review-results');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `baseline-${pr}-${old.slice(0, 12)}.json`), JSON.stringify({
      pr, reviewed: true, headCommit: old, verdict: 'fail', mustFix: ['x.ts:1 stale result'], shouldFix: [],
      reviewInputChars: 100000, reviewDurationMs: 3000,
    }));
    const h = harness({ review: { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [],
      requirements: ['DELTA-FINDING 1: FIXED'] } });
    let reads = 0, branchReads = 0;
    let fallback = false, remote: string | undefined, forkReads = 0;
    const forkPath = 'repos/source-owner/source-repo/git/ref/heads/feature/review';
    const gh = h.deps.gh;
    h.deps.gh = (args, timeout) => {
      if (race === 'fork' && args[0] === 'api' && args[1] === forkPath) {
        forkReads++;
        branchReads++;
        return ok(fresh);
      }
      if (args[0] === 'api' && args[1]?.includes('/compare/')) {
        if (args[1].includes(old) && (race === 'missing' || race === 'diverged')) {
          fallback = true;
          return race === 'missing' ? { status: 1, stdout: '', stderr: 'HTTP 404' } : ok('{"status":"diverged"}');
        }
        if (args.includes('Accept: application/vnd.github.diff')) return ok('diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+fresh\n');
        return ok(JSON.stringify({ status: 'ahead', merge_base_commit: { sha: old }, ahead_by: 1,
          commits: [{ sha: fresh, parents: [{ sha: old }] }] }));
      }
      const result = gh(args, timeout);
      if (!args.at(-1)?.includes('headRefOid')) return result;
      reads++;
      const headRefOid = fallback || race === 'persistent' || race === 'no-policy' || (race === 'settles' && reads === 1) ? old : fresh;
      const meta = JSON.parse(result.stdout);
      if (race === 'fork') {
        meta.isCrossRepository = true;
        meta.headRepositoryOwner = { login: 'source-owner' };
        meta.headRepository = { name: 'source-repo' };
      } else if (meta.url) {
        remote = meta.url.split('/pull/')[0] + '.git';
      }
      return ok(JSON.stringify({ ...meta, headRefOid }));
    };
    h.deps.git = args => {
      if (args.join(' ') === `ls-remote origin refs/pull/${pr}/head`) return ok(`${old}\trefs/pull/${pr}/head\n`);
      if (args[0] === 'ls-remote' && args[2] === 'refs/heads/feature/review' && (args[1] === remote || args[1] === 'origin')) {
        branchReads++;
        return ok(`${race === 'fork' || (race === 'foreign' && args[1] !== 'origin') ? old : fresh}\trefs/heads/feature/review\n`);
      }
      return { status: 1, stdout: '', stderr: 'No local history' };
    };
    const outcome = await runSelfReviewCliCommand([pr], { ...OPTS, json: true, sinceReview: 'baseline', noContextPack: true }, h.deps);
    const row = outcome.results[0];
    return { reads, branchReads, forkReads, fallback, refusal: row?.refusal, calls: h.reviewInputs.length, failed: outcome.failed, head: row?.headCommit,
      verdict: row?.verdict, delta: row?.deltaOutcome, reason: row?.deltaRefusal, retryable: row?.retryable,
      refusedRetries: h.emitted.filter(e => e.event === 'review.head-retry-refused').length,
      unconfirmed: h.emitted.filter(e => e.event === 'review.head-unconfirmed').length };
  } finally {
    if (policy === undefined) delete process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY;
    else process.env.ELANOUS_REVIEW_INTER_ROUND_POLICY = policy;
    if (priorConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(priorConfig, priorSource);
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GH-PULL-REF-STALE-NO-NEW-HEAD-PROOF', title: 'Review the confirmed branch head despite a stale pull ref',
  async run(ctx) {
    for (const race of ['stable', 'settles', 'persistent', 'fork', 'missing', 'diverged', 'foreign', 'no-policy'] as const) {
      const result = await review(join(ctx.universeRoot, race), race);
      ctx.recorder.event('review.branch-head', { race, ...result });
      const refused = result.failed === 1 && result.calls === 0 && result.refusal === 'stale-head' && result.retryable === true;
      let valid: boolean;
      if (race === 'missing' || race === 'diverged') valid = result.fallback && refused;
      else if (race === 'no-policy') valid = refused && result.refusedRetries === result.reads;
      else if (race === 'persistent' || race === 'foreign') {
        valid = refused && result.reason === 'current-pr-head-unavailable' && result.unconfirmed >= 2;
      } else {
        valid = result.failed === 0 && result.calls === 1 && result.head === fresh && result.verdict === 'pass'
          && result.delta === 'reviewed' && result.unconfirmed === (race === 'settles' ? 1 : 0);
      }
      if (!valid || result.branchReads < result.reads || (race === 'fork' && result.forkReads !== result.reads)
        || result.reads < 2) return simWorldFailure(JSON.stringify({ race, ...result }));
    }
    return { ok: true };
  },
}];
