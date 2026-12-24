// SELF-REVIEW-DELTA-REPO-UNAVAILABLE proof: `eln self review --since-review` from a worktree (.claude/wt/*) no longer refuses with
// `pr-repository-unavailable` or «--save 불가 — 확인된 40자 PR head» when one GitHub read misses. The repository falls back to the
// review repository's own `origin` (a real git worktree here · 0 GraphQL), and a head read is retried once. E1 — a saved review
// whose head is not an ancestor of the current head is reviewed in full with a one-line reason (never refused, never the old round
// reprinted). Reviewer · model unchanged (the fixture's fixed tier).
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { githubRepoFromRemoteUrl, runSelfReviewCliCommand } from '../../agent-substrate/self-review-cli.js';
import { HEAD_B, HEAD_NORMAL, OPTS, harness, isolateReviewState } from '../../agent-substrate/self-review-cli-test-fixture.js';
import type { SelfReviewCliDeps } from '../../agent-substrate/self-review-cli.js';

const state = isolateReviewState();
const scratch: string[] = [];
afterEach(() => { while (scratch.length) rmSync(scratch.pop()!, { recursive: true, force: true }); });

const PR = '5502';
function savedBaseline(head = HEAD_NORMAL): void {
  mkdirSync(join(state.root, 'review-results'), { recursive: true });
  writeFileSync(join(state.root, 'review-results', `baseline-${PR}-${head.slice(0, 12)}.json`), JSON.stringify({
    pr: PR, headCommit: head, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'], reviewInputChars: 100_000, reviewDurationMs: 60_000,
  }));
}

/** A real repository with origin = acme/widgets and a linked worktree under .claude/wt/ — what a hand works in. */
function worktree(): string {
  const root = mkdtempSync(join(tmpdir(), 'review-wt-'));
  scratch.push(root);
  const repo = join(root, 'repo');
  const run = (cwd: string, ...args: string[]) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); };
  mkdirSync(repo, { recursive: true });
  run(repo, 'init', '-q', '-b', 'main');
  run(repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'root');
  run(repo, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  const wt = join(repo, '.claude', 'wt', 'op-fix-1211');
  run(repo, 'worktree', 'add', '-q', '-b', 'op-fix-1211', wt);
  return wt;
}

/** gh: the anchors view misses `missAnchors` times · compare answers `compare` · the PR head is HEAD_B. Git: `remote get-url`
 *  runs for real in the worktree, the delta diff is answered locally, the PR metadata can miss after compare. */
function deps(o: { wt: string; missAnchors: number; missHeadsAfterCompare?: number; compare?: 'ahead' | 'diverged' | 'fail'; anchorsAnswer?: string; anchorsAnswerTimes?: number }) {
  const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] } });
  // Fixture heads do not exist in the worktree; scope measurement must not fetch the synthetic remote.
  h.deps.reviewGitRun = () => ({ status: 1, stdout: '', stderr: 'fixture commits unavailable' });
  const base = h.deps.gh;
  const seen = { anchors: 0, compare: [] as string[], originCalls: 0, headReads: 0, prDiff: 0 };
  let anchorMisses = o.missAnchors;
  let headMisses = 0; // armed at the compare: the next head read is the one the delta pins and --save requires
  let armed = false;
  h.deps.gh = (args, timeoutMs) => {
    if (args[0] === 'pr' && args[1] === 'view' && (args[args.indexOf('--json') + 1] ?? '').includes('baseRefOid')) {
      seen.anchors += 1;
      if (anchorMisses > 0) { anchorMisses -= 1; return { status: 1, stdout: '', stderr: 'GraphQL: API rate limit exceeded' }; }
      if (o.anchorsAnswer !== undefined && (o.anchorsAnswerTimes === undefined || seen.anchors <= o.anchorsAnswerTimes)) return { status: 0, stdout: o.anchorsAnswer, stderr: '' };
    }
    if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
      seen.compare.push(args[1]!);
      if (!armed && !args.includes('Accept: application/vnd.github.diff')) { armed = true; headMisses = o.missHeadsAfterCompare ?? 0; }
      if (o.compare === 'fail') return { status: 1, stdout: '', stderr: 'HTTP 401: Bad credentials' };
      if (args.includes('Accept: application/vnd.github.diff')) return { status: 0, stdout: 'diff --git a/src/x.ts b/src/x.ts\n+whole PR\n', stderr: '' };
      return o.compare === 'diverged'
        ? { status: 0, stdout: JSON.stringify({ status: 'diverged', merge_base_commit: { sha: 'f'.repeat(40) }, ahead_by: 1 }), stderr: '' }
        : { status: 0, stdout: JSON.stringify({ status: 'ahead', merge_base_commit: { sha: HEAD_NORMAL }, ahead_by: 1,
          commits: [{ sha: HEAD_B, parents: [{ sha: HEAD_NORMAL }] }] }), stderr: '' };
    }
    if (args[0] === 'pr' && args[1] === 'diff') { seen.prDiff += 1; }
    const result = base(args, timeoutMs);
    if (args[0] === 'pr' && args[1] === 'view' && result.status === 0 && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
      seen.headReads += 1;
      if (headMisses > 0) { headMisses -= 1; return { status: 1, stdout: '', stderr: 'HTTP 502' }; }
      return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
    }
    return result;
  };
  const realGit: SelfReviewCliDeps['git'] = (args) => {
    if (args.includes('remote') && args.includes('get-url')) {
      seen.originCalls += 1;
      const r = spawnSync('git', args, { cwd: o.wt, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    }
    if (args[0] === 'ls-remote') return { status: 0, stdout: `${HEAD_B}\trefs/heads/feature/review\n`, stderr: '' };
    if (args.includes('rev-parse')) return { status: 0, stdout: '', stderr: '' };
    if (args.includes('diff') && args.includes(HEAD_NORMAL) && args.includes(HEAD_B)) return { status: 0, stdout: 'diff --git a/src/x.ts b/src/x.ts\n+change\n', stderr: '' };
    return { status: 1, stdout: '', stderr: 'not in this fixture' };
  };
  h.deps.git = realGit;
  // The separate identity/round Git seam must not fetch the fixture's fictitious GitHub origin.
  h.deps.reviewGitRun = () => ({ status: 1, stdout: '', stderr: 'not in this fixture' });
  h.deps.reviewRepositoryPath = o.wt;
  return { h, seen };
}

test('pure: owner/name from an origin URL (scp-like · ssh · https) — nothing for a non-GitHub remote', () => {
  expect(githubRepoFromRemoteUrl('git@github.com:acme/widgets.git')).toBe('acme/widgets');
  expect(githubRepoFromRemoteUrl('ssh://git@github.com/acme/widgets.git')).toBe('acme/widgets');
  expect(githubRepoFromRemoteUrl('https://github.com/acme/widgets')).toBe('acme/widgets');
  expect(githubRepoFromRemoteUrl('https://x-access-token:abc@github.com/acme/widgets.git\n')).toBe('acme/widgets');
  expect(githubRepoFromRemoteUrl('https://gitlab.com/acme/widgets.git')).toBeNull();
});

test('U1: in a .claude/wt worktree the anchors view keeps missing (GraphQL window) → the repository comes from the worktree origin → the delta runs', async () => {
  savedBaseline();
  const wt = worktree();
  const { h, seen } = deps({ wt, missAnchors: Number.MAX_SAFE_INTEGER });
  const outcome = await runSelfReviewCliCommand([PR], { ...OPTS, json: true, sinceReview: 'baseline' }, h.deps);
  expect(outcome.results[0]).not.toMatchObject({ deltaRefusal: 'pr-repository-unavailable' });
  expect(outcome.failed).toBe(0);
  expect(seen.originCalls).toBeGreaterThan(0);
  expect(seen.compare.some((p) => p.startsWith(`repos/acme/widgets/compare/${HEAD_NORMAL}...${HEAD_B}`))).toBe(true);
  expect(outcome.results[0]).toMatchObject({ reviewed: true, verdict: 'pass' });
});

test('one GraphQL miss is retried before the origin fallback (no origin read when the retry answers)', async () => {
  savedBaseline();
  const wt = worktree();
  const { h, seen } = deps({ wt, missAnchors: 1 });
  const outcome = await runSelfReviewCliCommand([PR], { ...OPTS, json: true, sinceReview: 'baseline' }, h.deps);
  expect(outcome.failed).toBe(0);
  expect(seen.anchors).toBeGreaterThan(1);
  expect(seen.compare.some((p) => p.startsWith('repos/joosung80/elanous-agent/compare/'))).toBe(true); // the PR's own repo, from the retry
});

test('the head read that pins the delta (and --save) misses once → read again → the review is saved at that head', async () => {
  savedBaseline();
  const wt = worktree();
  const { h, seen } = deps({ wt, missAnchors: 0, missHeadsAfterCompare: 1 });
  const outcome = await runSelfReviewCliCommand([PR], { ...OPTS, json: true, sinceReview: 'baseline', save: 'pr' }, h.deps);
  expect(h.errs.filter((e) => e.includes('40자 PR head'))).toEqual([]);
  expect(outcome.failed).toBe(0);
  const saved = readdirSync(join(state.root, 'review-results')).filter((f) => f.startsWith(`pr-${PR}-${HEAD_B.slice(0, 12)}`));
  expect(saved).toHaveLength(1);
  expect(JSON.parse(readFileSync(join(state.root, 'review-results', saved[0]!), 'utf8')).headCommit).toBe(HEAD_B);
  expect(seen.headReads).toBeGreaterThan(1);
});

test('anchors answered with a non-object (null) are not a repository either → the worktree origin', async () => {
  savedBaseline();
  const wt = worktree();
  const { h, seen } = deps({ wt, missAnchors: 0, anchorsAnswer: 'null' });
  const outcome = await runSelfReviewCliCommand([PR], { ...OPTS, json: true, sinceReview: 'baseline' }, h.deps);
  expect(outcome.results[0]).not.toMatchObject({ deltaRefusal: 'pr-repository-unavailable' });
  expect(seen.compare.some((p) => p.startsWith('repos/acme/widgets/compare/'))).toBe(true);
});

test('a non-object answer once, then a valid one → the PR\'s own repository (the retry wins before any origin fallback)', async () => {
  savedBaseline();
  const wt = worktree();
  const { h, seen } = deps({ wt, missAnchors: 0, anchorsAnswer: 'null', anchorsAnswerTimes: 1 });
  const outcome = await runSelfReviewCliCommand([PR], { ...OPTS, json: true, sinceReview: 'baseline' }, h.deps);
  expect(outcome.failed).toBe(0);
  expect(seen.compare.some((p) => p.startsWith('repos/joosung80/elanous-agent/compare/'))).toBe(true);
  expect(seen.compare.some((p) => p.startsWith('repos/acme/widgets/'))).toBe(false);
});

test('a compare that does not answer is not «not an ancestor»: refused as compare-unavailable — never a silent full review', async () => {
  savedBaseline();
  const wt = worktree();
  const { h } = deps({ wt, missAnchors: 0, compare: 'fail' });
  const outcome = await runSelfReviewCliCommand([PR], { ...OPTS, json: true, sinceReview: 'baseline' }, h.deps);
  expect(outcome.results[0]).toMatchObject({ reviewed: false, deltaRefusal: 'compare-unavailable' });
  expect(h.out.filter((l) => l.includes('saved-review-head-not-ancestor'))).toEqual([]);
  expect(h.reviewInputs).toHaveLength(0);
});

test('E1: a saved review whose head is not an ancestor → a full review with a one-line reason (not refused · not the old round)', async () => {
  savedBaseline();
  const wt = worktree();
  const { h, seen } = deps({ wt, missAnchors: 0, compare: 'diverged' });
  const outcome = await runSelfReviewCliCommand([PR], { ...OPTS, json: true, sinceReview: 'baseline' }, h.deps);
  expect(outcome.failed).toBe(0);
  expect(seen.compare[0]).toBe('repos/joosung80/elanous-agent/compare/0123456789abcdef0123456789abcdef01234567...bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  const reason = h.out.filter((l) => l.includes('saved-review-head-not-ancestor'));
  expect(reason).toHaveLength(1);
  expect(reason[0]).toBe('PR 5502: 저장 head로 비교할 수 없어 전체 리뷰로 전환합니다 (saved-review-head-not-ancestor).');
  expect(outcome.results[0]).not.toMatchObject({ refusal: 'delta-base-invalid' });
  expect(outcome.results[0]).toMatchObject({ reviewed: true, verdict: 'pass' }); // a new verdict — not the saved «fail» reprinted
  expect(outcome.results[0]).not.toMatchObject({ deltaOutcome: 'reused' });
  expect(h.reviewInputs).toHaveLength(1);
  expect(h.reviewInputs[0]!.prDiff).toContain('+whole PR'); // the whole PR change, not a delta
  expect(existsSync(join(state.root, 'review-results'))).toBe(true);
});
