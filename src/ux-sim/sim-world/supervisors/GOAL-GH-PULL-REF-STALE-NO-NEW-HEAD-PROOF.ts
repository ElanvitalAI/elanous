import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { loadHqGitOffloadPolicy } from '../../../kit/hq-git-offload/index.js';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness, OPTS } from '../../../agent-substrate/self-review-cli-repo-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const old = 'da90ea29'.padEnd(40, '0'), fresh = '2b730fea'.padEnd(40, '0');
const pr = '43630';
const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });

async function review(root: string, race: 'once' | 'moved-tip' | 'missing-tip' | 'stable' | 'settles' | 'persistent' | 'fork' | 'foreign' | 'missing' | 'diverged' | 'no-policy') {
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
    const events: string[] = []; let gitCalls = 0;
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
      reads++; events.push('view');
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
      gitCalls++; events.push('git:' + args.join(' '));
      if (['once', 'moved-tip', 'missing-tip'].includes(race)) {
        if (args[0] === 'rev-parse') return ok(args.at(-1)?.includes('da90') ? old + '\n' : fresh + '\n');
        if (args[0] === 'cat-file') return ok('');
        if (args[0] === 'merge-base') return ok(old + '\n');
        if (args[0] === 'diff') return ok('diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+fresh\n');
      }
      if (args.join(' ') === `ls-remote origin refs/pull/${pr}/head`) return ok(`${old}\trefs/pull/${pr}/head\n`);
      if (args[0] === 'ls-remote' && args[2] === 'refs/heads/feature/review' && (args[1] === remote || args[1] === 'origin')) {
        branchReads++;
        if ((race === 'moved-tip' || race === 'missing-tip') && branchReads >= 2) return ok(race === 'moved-tip' ? `${old}\trefs/heads/feature/review\n` : '');
        return ok(`${race === 'fork' || (race === 'foreign' && args[1] !== 'origin') ? old : fresh}\trefs/heads/feature/review\n`);
      }
      return { status: 1, stdout: '', stderr: 'No local history' };
    };
    const outcome = await runSelfReviewCliCommand([pr], { ...OPTS, json: true, sinceReview: 'baseline', noContextPack: true }, h.deps);
    const row = outcome.results[0];
    return { events, gitCalls, reads, branchReads, forkReads, fallback, refusal: row?.refusal, calls: h.reviewInputs.length, failed: outcome.failed, head: row?.headCommit,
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

// A real repository and real git starts: three saved rounds make the review measure
// its current PR-own files more than once. Disable the independent shared git memo
// only for this scene so that it cannot hide a missing per-review pureOnce cache.
async function reviewGitStarts(root: string) {
  const repo = join(root, 'repo'), trace = join(root, 'trace.jsonl');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`fixture git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-b', 'main');
  git('config', 'user.name', 'Review Scene'); git('config', 'user.email', 'scene@example.test');
  writeFileSync(join(repo, 'x.ts'), 'base\n'); git('add', '.'); git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/main', base); git('remote', 'add', 'origin', repo);
  const heads: string[] = [];
  for (let i = 0; i < 4; i++) {
    writeFileSync(join(repo, 'x.ts'), `change ${i}\n`); git('add', '.'); git('commit', '-m', `head ${i}`);
    heads.push(git('rev-parse', 'HEAD'));
  }
  const head = heads[3]!;
  const dir = join(root, 'review-results'); mkdirSync(dir);
  for (let i = 0; i < 3; i++) writeFileSync(join(dir, `prior-${pr}-${heads[i]!.slice(0, 12)}.json`), JSON.stringify({
    pr, headCommit: heads[i], reviewed: true, verdict: 'fail', mustFix: ['x.ts:1 issue'], shouldFix: [],
    reviewedAt: i + 1, reviewInputChars: 100000, reviewDurationMs: 3000,
  }));
  const h = harness({ review: { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] } });
  h.deps.reviewRepositoryPath = repo;
  const gh = h.deps.gh;
  h.deps.gh = (args, timeout) => {
    const r = gh(args, timeout);
    if (args[0] === 'pr' && args[1] === 'view') {
      const row = JSON.parse(r.stdout);
      if ('headRefOid' in row) row.headRefOid = head;
      if ('baseRefOid' in row) row.baseRefOid = base;
      return { ...r, stdout: JSON.stringify(row) };
    }
    if (args[0] === 'api' && args[1]?.includes('/compare/')) return ok(args.includes('Accept: application/vnd.github.diff')
      ? 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-base\n+change\n'
      : JSON.stringify({ status: 'ahead', merge_base_commit: { sha: base }, ahead_by: 1, commits: [{ sha: head, parents: [heads[2]] }] }));
    return r;
  };
  h.deps.git = (args, _timeout, env) => {
    if (args[0] === 'ls-remote') return ok(`${head}\t${args[2]}\n`);
    // This fixture's local origin is the repository itself; no outside network is used.
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: env ?? process.env });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const previous = process.env.ELANOUS_STATE_DIR, previousTrace = process.env.GIT_TRACE2_EVENT;
  const priorConfig = getElanousConfigDirOverride(), priorSource = getElanousConfigDirOverrideSource();
  const policy = loadHqGitOffloadPolicy(), memoEnabled = policy?.git_memo.enabled;
  try {
    process.env.ELANOUS_STATE_DIR = root; process.env.GIT_TRACE2_EVENT = trace; setElanousConfigDir(root);
    if (policy) policy.git_memo.enabled = false;
    const outcome = await runSelfReviewCliCommand([pr], { ...OPTS, json: true, noContextPack: true }, h.deps);
    const starts = readFileSync(trace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
      .filter(row => row.event === 'start' && Array.isArray(row.argv));
    const target = ['diff', '--name-only', '--no-renames', '-z', `${base}..${head}`];
    const targetStarts = starts.filter(row => JSON.stringify(row.argv.slice(-target.length)) === JSON.stringify(target)).length;
    return { failed: outcome.failed, modelCalls: h.reviewInputs.length, starts: starts.length, target, targetStarts };
  } finally {
    if (policy && memoEnabled !== undefined) policy.git_memo.enabled = memoEnabled;
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    if (previousTrace === undefined) delete process.env.GIT_TRACE2_EVENT; else process.env.GIT_TRACE2_EVENT = previousTrace;
    if (priorConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(priorConfig, priorSource);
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
    for (const race of ['once', 'moved-tip', 'missing-tip'] as const) {
      const result = await review(join(ctx.universeRoot, race), race);
      ctx.recorder.event('review.read-once', { race, ...result });
      const views = result.events.reduce<number[]>((indices, event, i) => { if (event === 'view') indices.push(i); return indices; }, []);
      const tips = result.events.reduce<number[]>((indices, event, i) => { if (event.startsWith('git:ls-remote ') && event.endsWith('refs/heads/feature/review')) indices.push(i); return indices; }, []);
      if (race === 'once') {
        // The compare request invalidates the first confirmation. After the second view,
        // the unchanged branch alone must answer the remaining freshness checks.
        if (result.failed !== 0 || result.calls !== 1 || result.reads !== 2 || tips.filter(i => i > views[1]!).length < 2 || result.gitCalls >= 100)
          return simWorldFailure(`stable review: expected 2 head views, at least 2 subsequent branch checks, fewer than 100 git calls and one successful review; observed ${JSON.stringify(result)}`);
      } else {
        // First tip confirms the head; the second moves or disappears. A fresh view
        // must follow that changed tip, and the stale answer must be refused.
        if (tips.length < 2 || !views.some(i => i > tips[1]!) || result.calls !== 0 || result.refusal !== 'stale-head' || result.reason !== 'current-pr-head-unavailable')
          return simWorldFailure(`${race}: expected full head re-query after changed tip and stale-head refusal; observed ${JSON.stringify(result)}`);
      }
    }
    const starts = await reviewGitStarts(join(ctx.universeRoot, 'real-git'));
    ctx.recorder.event('review.real-git-starts', starts);
    if (starts.failed !== 0 || starts.modelCalls !== 1 || starts.starts >= 100 || starts.targetStarts !== 1)
      return simWorldFailure(`review git starts: expected successful review, fewer than 100 starts and exactly 1 identical PR-own file diff; observed ${JSON.stringify(starts)}`);
    return { ok: true };
  },
}];
