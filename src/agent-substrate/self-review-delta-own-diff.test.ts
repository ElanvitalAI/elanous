import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ROLE_REVIEWER_FALLBACK_MODEL,
  evaluateReviewDeltaOwnDiff,
  deltaDiffWithoutMainMerges,
  isSavedReviewReusable,
  reviewRangeDelta,
  runSelfReviewCliCommand,
  type SelfReviewCliDeps,
  type SelfReviewCliOpts,
} from './self-review-cli.js';
import { gitAt } from '../git-fs/smart-run.js';
import type { ReviewResult } from './pr-reviewer.js';

let testStateRoot: string;
let previousStateRoot: string | undefined;

beforeEach(() => {
  previousStateRoot = process.env.ELANOUS_STATE_DIR;
  testStateRoot = mkdtempSync(join(tmpdir(), 'elanous-review-delta-own-diff-'));
  process.env.ELANOUS_STATE_DIR = testStateRoot;
});

afterEach(() => {
  if (previousStateRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = previousStateRoot;
  rmSync(testStateRoot, { recursive: true, force: true });
});

const HEAD_NORMAL = '0123456789abcdef0123456789abcdef01234567';
const BASE_NORMAL = 'aaaabbbbccccddddeeeeffff0000111122223333';
const OPTS: SelfReviewCliOpts = { intent: '수용기준 X', reviewerMix: null };

function harness(o: { review?: ReviewResult } = {}) {
  const reviewInputs: Parameters<SelfReviewCliDeps['reviewPullRequest']>[0][] = [];
  let reportApiResponder: (() => void) | undefined;
  const apiLlm = async () => { reportApiResponder?.(); return 'api'; };
  let clock = 1000;
  const reviews = o.review ? [o.review] : [];
  const deps: SelfReviewCliDeps = {
    gh: (args) => {
      if (args[1] === 'diff') return { status: 0, stdout: 'diff --git a/x b/x\n+1\n', stderr: '' };
      if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
        return { status: 0, stdout: 'diff --git a/x b/x\n+1\n', stderr: '' };
      }
      const jsonIdx = args.indexOf('--json');
      const fields = jsonIdx >= 0 ? (args[jsonIdx + 1] ?? '').split(',').map(f => f.trim()).filter(Boolean) : [];
      const full: Record<string, unknown> = {
        title: 'PR 제목',
        body: '',
        headRefOid: HEAD_NORMAL, isCrossRepository: false,
        headRefName: 'feature/review',
        baseRefName: 'main',
        headRepositoryOwner: { login: 'joosung80' },
        headRepository: { name: 'elanous-agent' },
        url: 'https://github.com/joosung80/elanous-agent/pull/41135',
        baseRefOid: BASE_NORMAL,
      };
      const picked: Record<string, unknown> = {};
      for (const f of fields) if (f in full) picked[f] = full[f]!;
      return { status: 0, stdout: JSON.stringify(picked), stderr: '' };
    },
    reviewPullRequest: async (input, llm) => {
      reviewInputs.push(input);
      try { await llm('prompt'); } catch { /* noop */ }
      return reviews.shift() ?? { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true };
    },
    renderReview: () => 'rendered',
    makeApiLlm: (model, options) => {
      reportApiResponder = () => options?.onResolved?.('fake-api', model);
      return apiLlm;
    },
    makeAcpLlm: (opts) => async () => {
      opts.onResolved?.(`acp:${opts.backend}`, opts.model ?? opts.backend);
      return 'acp';
    },
    registerSink: async () => {},
    log: () => {},
    info: () => {},
    error: () => {},
    print: () => {},
    now: () => (clock += 25),
    envModel: () => 'fake-review-model',
    lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
  };
  return { deps, reviewInputs };
}

describe('REVIEW-DELTA-OWN-DIFF synthetic E4: PR-own diff comparison excludes main merges and enforces policy', () => {
  function initSyntheticPrRepo() {
    const repoDir = mkdtempSync(join(tmpdir(), 'review-delta-own-diff-e4-'));
    const git = gitAt(repoDir);
    const must = (args: string[]) => {
      const r = git(args);
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    must(['init', '-b', 'main']);
    must(['config', 'user.name', 'Test User']);
    must(['config', 'user.email', 'test@example.com']);

    writeFileSync(join(repoDir, 'base.ts'), 'export const base = 1;\n', 'utf8');
    writeFileSync(join(repoDir, 'pr-feature.ts'), 'export const oldLine = "before";\nexport const kept = 1;\n', 'utf8');
    must(['add', '.']);
    must(['commit', '-m', 'init main']);
    const oldBase = must(['rev-parse', 'HEAD']);

    // Create PR branch with its own change
    must(['checkout', '-b', 'pr/own-diff']);
    writeFileSync(join(repoDir, 'pr-feature.ts'), 'export const oldLine = "pr-v1";\nexport const kept = 1;\nexport const addedByPr = true;\n', 'utf8');
    must(['add', 'pr-feature.ts']);
    must(['commit', '-m', 'feat: PR own change v1']);
    const oldHead = must(['rev-parse', 'HEAD']);

    // Advance main with a huge 25KB file (> 20,562 chars) that must NOT contaminate PR delta
    must(['checkout', 'main']);
    const bigMainContent = Array.from({ length: 400 }, (_, i) => `export const mainLine_${i} = "${'m'.repeat(60)}";`).join('\n') + '\n';
    writeFileSync(join(repoDir, 'main-big.ts'), bigMainContent, 'utf8');
    must(['add', 'main-big.ts']);
    must(['commit', '-m', 'chore: large unrelated main advance']);
    const newBase = must(['rev-parse', 'HEAD']);

    // Merge main into PR branch with NO additional PR-own edits
    must(['checkout', 'pr/own-diff']);
    must(['merge', '--no-edit', 'main']);
    const headMainMergeOnly = must(['rev-parse', 'HEAD']);

    // Add & delete PR-own lines on top of the main merge
    writeFileSync(join(repoDir, 'pr-feature.ts'), 'export const oldLine = "pr-v2";\nexport const addedByPr = true;\nexport const extraPrLine = 42;\n', 'utf8');
    must(['add', 'pr-feature.ts']);
    must(['commit', '-m', 'fix: PR own addition and deletion']);
    const headOwnChanged = must(['rev-parse', 'HEAD']);

    // Also create a second PR-own file for scope-cap check
    writeFileSync(join(repoDir, 'pr-second.ts'), 'export const second = true;\n', 'utf8');
    must(['add', 'pr-second.ts']);
    must(['commit', '-m', 'feat: touch second PR file']);
    const headTwoOwnFiles = must(['rev-parse', 'HEAD']);

    return { repoDir, git, oldBase, oldHead, newBase, headMainMergeOnly, headOwnChanged, headTwoOwnFiles };
  }

  test('commit-tree merge with hidden content is not excluded as a main-only merge', () => {
    const repo = initSyntheticPrRepo();
    try {
      const must = (args: string[]) => {
        const result = repo.git(args);
        if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
        return result.stdout.trim();
      };
      must(['checkout', '--detach', repo.oldHead]);
      writeFileSync(join(repo.repoDir, 'hidden.ts'), 'export const hidden = true;\n');
      must(['add', 'hidden.ts']);
      const tree = must(['write-tree']);
      const forged = must(['commit-tree', tree, '-p', repo.oldHead, '-p', repo.oldBase, '-m', 'synthetic merge']);
      // Simulate an inconclusive empty remerge-diff; the commit and trees remain real Git objects.
      const h = harness();
      h.deps.reviewRepositoryPath = repo.repoDir;
      h.deps.git = (args) => {
        const actual = args[0] === '-C' ? args.slice(2) : args;
        if (actual[0] === 'show' && actual.includes('--remerge-diff') && actual.includes(forged)) return { status: 0, stdout: '', stderr: '' };
        if (actual[0] === 'fetch') return { status: 0, stdout: '', stderr: '' };
        if (actual.join(' ').startsWith('rev-parse --verify refs/elanous/review-base/')) return { status: 0, stdout: repo.newBase + '\n', stderr: '' };
        return repo.git(actual);
      };
      expect(deltaDiffWithoutMainMerges('41135', repo.oldHead, forged, h.deps)).toEqual({ error: 'main-merge-tree-mismatch' });
      expect(deltaDiffWithoutMainMerges('41135', repo.oldHead, repo.headMainMergeOnly, h.deps)).toMatchObject({ diff: '' });
    } finally {
      rmSync(repo.repoDir, { recursive: true, force: true });
    }
  });

  test('two reviews that read main at once both keep their delta, also when the remerge diff is cut off', () => {
    const repo = initSyntheticPrRepo(), origin = mkdtempSync(join(tmpdir(), 'review-delta-origin-'));
    try {
      const must = (args: string[]) => { const r = repo.git(args); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
      must(['clone', '-q', '--bare', repo.repoDir, join(origin, 'o.git')]);
      must(['remote', 'add', 'origin', join(origin, 'o.git')]);
      must(['update-ref', 'refs/remotes/origin/main', repo.oldBase]);
      // The other review holds the tracking ref while this one reads the base.
      writeFileSync(join(repo.repoDir, '.git/refs/remotes/origin/main.lock'), '');
      expect(repo.git(['fetch', 'origin', 'refs/heads/main']).status).not.toBe(0);
      const h = harness();
      h.deps.reviewRepositoryPath = repo.repoDir;
      h.deps.git = args => {
        const actual = args[0] === '-C' ? args.slice(2) : args;
        const done = actual.includes('--remerge-diff') ? { status: null, stdout: '', stderr: 'timeout' } : repo.git(actual);
        // Another review's fetch lands right after this one's: the one file both would write now names an older commit.
        if (actual[0] === 'fetch') writeFileSync(join(repo.repoDir, '.git/FETCH_HEAD'), `${repo.oldBase}\t\tbranch 'main' of origin\n`);
        return done;
      };
      expect(deltaDiffWithoutMainMerges('41135', repo.oldHead, repo.headMainMergeOnly, h.deps)).toMatchObject({ diff: '' });
      must(['checkout', '-q', '--detach', repo.oldHead]);
      const forged = must(['commit-tree', must(['write-tree']), '-p', repo.oldHead, '-p', repo.newBase, '-m', 'main without its file']);
      expect(deltaDiffWithoutMainMerges('41135', repo.oldHead, forged, h.deps)).toEqual({ error: 'main-merge-resolution-unknown' });
      expect(must(['for-each-ref', 'refs/elanous/'])).toBe('');
    } finally { rmSync(repo.repoDir, { recursive: true, force: true }); rmSync(origin, { recursive: true, force: true }); }
  });

  test('commit-tree mismatch triggers CLI merge-base review and explains why', async () => {
    const repo = initSyntheticPrRepo();
    try {
      const must = (args: string[]) => {
        const result = repo.git(args);
        if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
        return result.stdout.trim();
      };
      must(['checkout', '--detach', repo.oldHead]);
      writeFileSync(join(repo.repoDir, 'hidden.ts'), 'export const hidden = true;\n');
      must(['add', 'hidden.ts']);
      const tree = must(['write-tree']);
      const forged = must(['commit-tree', tree, '-p', repo.oldHead, '-p', repo.oldBase, '-m', 'synthetic merge']);
      const resultsDir = join(testStateRoot, 'review-results');
      mkdirSync(resultsDir, { recursive: true });
      writeFileSync(join(resultsDir, `baseline-41135-${repo.oldHead.slice(0, 12)}.json`), JSON.stringify({
        pr: '41135', headCommit: repo.oldHead, reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [],
        requestedEngine: 'claude', respondedEngine: 'claude', reviewInputChars: 3200, reviewDurationMs: 2500,
      }));
      const h = harness();
      const messages: string[] = [];
      h.deps.info = message => { messages.push(message); };
      h.deps.reviewRepositoryPath = repo.repoDir;
      h.deps.git = args => {
        if (args[0] === 'ls-remote') return { status: 0, stdout: `${forged}\trefs/heads/feature/review\n`, stderr: '' };
        const actual = args[0] === '-C' ? args.slice(2) : args;
        if (actual[0] === 'show' && actual.includes('--remerge-diff') && actual.includes(forged)) return { status: 0, stdout: '', stderr: '' };
        if (actual[0] === 'fetch') return { status: 0, stdout: '', stderr: '' };
        if (actual.join(' ').startsWith('rev-parse --verify refs/elanous/review-base/')) return { status: 0, stdout: repo.newBase + '\n', stderr: '' };
        return repo.git(actual);
      };
      const originalGh = h.deps.gh;
      h.deps.gh = (args, timeout) => {
        if (args[0] === 'api' && (args[1] ?? '').includes('/compare/') && args.includes('Accept: application/vnd.github.diff')) {
          return { status: 0, stdout: must(['diff', repo.oldBase, forged]), stderr: '' };
        }
        if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
          return { status: 0, stdout: JSON.stringify({ status: 'ahead', merge_base_commit: { sha: repo.oldHead }, ahead_by: 1,
            commits: [{ sha: forged, parents: [{ sha: repo.oldHead }, { sha: repo.oldBase }] }] }), stderr: '' };
        }
        const result = originalGh(args, timeout);
        if (args[0] === 'pr' && args[1] === 'view' && result.status === 0 && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
          return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: forged, baseRefOid: repo.oldBase }) };
        }
        return result;
      };
      const outcome = await runSelfReviewCliCommand(['41135'], { ...OPTS, json: true, sinceReview: 'baseline', noContextPack: true }, h.deps);
      expect(outcome.failed).toBe(0);
      expect(h.reviewInputs).toHaveLength(1);
      expect(JSON.stringify(h.reviewInputs[0])).toContain('hidden.ts');
      expect(outcome.results[0]).toMatchObject({ reviewed: true, headCommit: forged, reviewedDiff: 'merge-base', mergeBaseReason: 'main-merge-tree-mismatch' });
      expect(outcome.results[0]?.deltaOutcome).not.toBe('reused');
      expect(messages.some(message => message.includes('main-merge-tree-mismatch') && message.includes('리뷰'))).toBe(true);
    } finally {
      rmSync(repo.repoDir, { recursive: true, force: true });
    }
  }, 30_000);

  test('main-only merge reuses valid saved review with linked evidence; PR-own add/delete reviews ONLY own diff with size/scope caps; missing/invalid prior review & unresolvable base/head fail safely', async () => {
    const repo = initSyntheticPrRepo();
    try {
      const validPrior: Record<string, unknown> = {
        pr: '41135',
        headCommit: repo.oldHead,
        reviewed: true,
        verdict: 'pass',
        mustFix: [],
        shouldFix: [],
        requestedEngine: 'claude',
        respondedEngine: 'claude',
        reviewInputChars: 3200,
        reviewDurationMs: 2500,
      };

      // 1. Main merge ONLY (25KB main advance) + identical PR-own diff + valid prior review -> reuse & link prior evidence
      const mainOnly = evaluateReviewDeltaOwnDiff({
        git: repo.git,
        oldBase: repo.oldBase,
        oldHead: repo.oldHead,
        newBase: repo.newBase,
        newHead: repo.headMainMergeOnly,
        priorReview: validPrior,
        priorReviewFile: `baseline-41135-${repo.oldHead.slice(0, 12)}.json`,
      });
      expect(mainOnly.ok).toBe(true);
      expect(mainOnly.action).toBe('reuse');
      if (mainOnly.action === 'reuse') {
        expect(mainOnly.ownDiffEqual).toBe(true);
        expect(mainOnly.mainChanged).toBe(true);
        expect(mainOnly.deltaChars).toBe(0);
        expect(mainOnly.ownChangedFiles).toEqual([]);
        expect(mainOnly.reusedEvidence.headCommit).toBe(repo.oldHead);
        expect(mainOnly.reusedEvidence.file).toBe(`baseline-41135-${repo.oldHead.slice(0, 12)}.json`);
        expect(mainOnly.reusedEvidence.oldPatchId).toBe(mainOnly.reusedEvidence.newPatchId);
      }

      // 2. PR-own addition + deletion on top of huge 25KB main merge -> reviews ONLY pr-feature.ts own diff (excludes main-big.ts!)
      const ownEdit = evaluateReviewDeltaOwnDiff({
        git: repo.git,
        oldBase: repo.oldBase,
        oldHead: repo.oldHead,
        newBase: repo.newBase,
        newHead: repo.headOwnChanged,
        priorReview: validPrior,
      });
      expect(ownEdit.ok).toBe(true);
      expect(ownEdit.action).toBe('review-delta');
      if (ownEdit.action === 'review-delta') {
        expect(ownEdit.ownDiffEqual).toBe(false);
        expect(ownEdit.mainChanged).toBe(true);
        expect(ownEdit.ownChangedFiles).toEqual(['pr-feature.ts']);
        expect(ownEdit.deltaDiff).toContain('pr-v2');
        expect(ownEdit.deltaDiff).toContain('extraPrLine');
        expect(ownEdit.deltaDiff).not.toContain('main-big.ts');
        expect(ownEdit.deltaDiff).not.toContain('mainLine_0');
        expect(ownEdit.deltaChars).toBeLessThan(20_562); // 출처: #41109 · REVIEW-INTERDIFF-ONLY 예산
      }

      // 2b. Size & file-scope caps apply ONLY to PR-own delta (fail-closed when PR-own delta itself exceeds cap)
      const overCharCap = evaluateReviewDeltaOwnDiff({
        git: repo.git,
        oldBase: repo.oldBase,
        oldHead: repo.oldHead,
        newBase: repo.newBase,
        newHead: repo.headOwnChanged,
        priorReview: validPrior,
        maxDeltaChars: 50, // 출처: #41109 · 시험용 PR 자기 델타 크기 상한 주입
      });
      expect(overCharCap.ok).toBe(false);
      expect(overCharCap.action).toBe('refuse');
      expect(overCharCap.reason).toBe('delta-diff-over-20562-chars');

      const overFileCap = evaluateReviewDeltaOwnDiff({
        git: repo.git,
        oldBase: repo.oldBase,
        oldHead: repo.oldHead,
        newBase: repo.newBase,
        newHead: repo.headTwoOwnFiles,
        priorReview: validPrior,
        maxDeltaFiles: 1, // 출처: #41109 · 시험용 PR 자기 변경 파일 수 상한 주입
      });
      expect(overFileCap.ok).toBe(false);
      expect(overFileCap.action).toBe('refuse');
      expect(overFileCap.reason).toBe('delta-files-over-cap');
      expect(overFileCap.ownChangedFiles).toEqual(['pr-feature.ts', 'pr-second.ts']);

      // 3. Prior review absent -> NEVER skips (safe full-review)
      const missingPrior = evaluateReviewDeltaOwnDiff({
        git: repo.git,
        oldBase: repo.oldBase,
        oldHead: repo.oldHead,
        newBase: repo.newBase,
        newHead: repo.headMainMergeOnly,
        priorReview: null,
      });
      expect(missingPrior.ok).toBe(false);
      expect(missingPrior.action).toBe('full-review');
      expect(missingPrior.reason).toBe('prior-review-missing');

      // 4. Prior review invalid under current policy (GLM / mismatch / invalid flag) -> NEVER skips
      const glmPrior = { ...validPrior, model: ROLE_REVIEWER_FALLBACK_MODEL, respondedEngine: 'glm' };
      expect(isSavedReviewReusable(glmPrior).reusable).toBe(false);
      const invalidGlm = evaluateReviewDeltaOwnDiff({
        git: repo.git,
        oldBase: repo.oldBase,
        oldHead: repo.oldHead,
        newBase: repo.newBase,
        newHead: repo.headMainMergeOnly,
        priorReview: glmPrior,
      });
      expect(invalidGlm.ok).toBe(false);
      expect(invalidGlm.action).toBe('full-review');
      expect(invalidGlm.reason).toBe('prior-review-invalid');

      const mismatchPrior = { ...validPrior, invalid: true, invalidReason: 'responded-model-mismatch' };
      const invalidFlag = evaluateReviewDeltaOwnDiff({
        git: repo.git,
        oldBase: repo.oldBase,
        oldHead: repo.oldHead,
        newBase: repo.newBase,
        newHead: repo.headMainMergeOnly,
        priorReview: mismatchPrior,
      });
      expect(invalidFlag.ok).toBe(false);
      expect(invalidFlag.action).toBe('full-review');
      expect(invalidFlag.reason).toBe('prior-review-invalid');

      // 5. Base / HEAD identification failure & unmeasured patch-id -> NEVER skips (fail-closed)
      const badBase = evaluateReviewDeltaOwnDiff({
        git: repo.git,
        oldBase: '0'.repeat(40),
        oldHead: repo.oldHead,
        newBase: repo.newBase,
        newHead: repo.headMainMergeOnly,
        priorReview: validPrior,
      });
      expect(badBase.ok).toBe(false);
      expect(badBase.action).toBe('refuse');
      expect(badBase.reason).toBe('base-or-head-unresolvable');

      const badHead = evaluateReviewDeltaOwnDiff({
        git: repo.git,
        oldBase: repo.oldBase,
        oldHead: 'not-a-sha',
        newBase: repo.newBase,
        newHead: repo.headMainMergeOnly,
        priorReview: validPrior,
      });
      expect(badHead.ok).toBe(false);
      expect(badHead.action).toBe('refuse');
      expect(badHead.reason).toBe('base-or-head-unresolvable');

      // Inject patch-id failure -> uncertainty never skips
      const failingPatchIdGit: typeof repo.git = (args, opts) => {
        if (args[0] === 'patch-id') return { status: 1, stdout: '', stderr: 'injected patch-id failure' };
        return repo.git(args, opts);
      };
      const uncertainPatchId = evaluateReviewDeltaOwnDiff({
        git: failingPatchIdGit,
        oldBase: repo.oldBase,
        oldHead: repo.oldHead,
        newBase: repo.newBase,
        newHead: repo.headMainMergeOnly,
        priorReview: validPrior,
      });
      expect(uncertainPatchId.ok).toBe(false);
      expect(uncertainPatchId.action).toBe('refuse');
      expect(uncertainPatchId.reason).toBe('patch-id-unmeasured');

      // 6. End-to-end CLI seam (`runSelfReviewCliCommand` + `reviewRangeDelta`) on local repo without remote origin:
      //    (a) Valid prior review + 25KB main-merge-only -> reused (0 LLM calls) with linked evidence
      const rd = reviewRangeDelta(repo.oldHead, repo.headMainMergeOnly, { reviewRepositoryPath: repo.repoDir });
      expect(rd).not.toBeNull();
      expect(rd!.same).toBe(true);

      const resultsDir = join(testStateRoot, 'review-results');
      mkdirSync(resultsDir, { recursive: true });
      const savedFile = `baseline-41135-${repo.oldHead.slice(0, 12)}.json`;
      writeFileSync(join(resultsDir, savedFile), JSON.stringify(validPrior));

      const hReuse = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [] } });
      hReuse.deps.reviewRepositoryPath = repo.repoDir;
      const baseGhReuse = hReuse.deps.gh;
      hReuse.deps.gh = (args, timeout) => {
        if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) {
          return args.includes('Accept: application/vnd.github.diff')
            ? { status: 0, stdout: 'm'.repeat(25_000), stderr: '' }
            : { status: 0, stdout: JSON.stringify({ status: 'ahead', ahead_by: 1, merge_base_commit: { sha: repo.oldHead }, commits: [{ sha: repo.headMainMergeOnly, parents: [{ sha: repo.oldHead }] }] }), stderr: '' };
        }
        const r = baseGhReuse(args, timeout);
        if (args[0] === 'pr' && args[1] === 'view' && r.status === 0 && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
          return { ...r, stdout: JSON.stringify({ ...JSON.parse(r.stdout), headRefOid: repo.headMainMergeOnly }) };
        }
        return r;
      };
      const reuseOutcome = await runSelfReviewCliCommand(['41135'], { ...OPTS, json: true, noContextPack: true }, hReuse.deps);
      expect(reuseOutcome.failed).toBe(0);
      expect(hReuse.reviewInputs).toHaveLength(0);
      expect(reuseOutcome.results[0]).toMatchObject({
        reviewed: true,
        verdict: 'pass',
        headCommit: repo.headMainMergeOnly,
        deltaOutcome: 'reused',
        reusedFromHead: repo.oldHead,
        reusedReviewFile: savedFile,
      });

      //    (b) Invalid GLM saved review -> NOT selected for reuse; CLI runs a real review instead of skipping
      writeFileSync(join(resultsDir, savedFile), JSON.stringify(glmPrior));
      const hInvalid = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [] } });
      hInvalid.deps.reviewRepositoryPath = repo.repoDir;
      const baseGhInvalid = hInvalid.deps.gh;
      hInvalid.deps.gh = (args, timeout) => {
        const r = baseGhInvalid(args, timeout);
        if (args[0] === 'pr' && args[1] === 'view' && r.status === 0 && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid')) {
          return { ...r, stdout: JSON.stringify({ ...JSON.parse(r.stdout), headRefOid: repo.headMainMergeOnly }) };
        }
        return r;
      };
      const invalidOutcome = await runSelfReviewCliCommand(['41135'], { ...OPTS, json: true, noContextPack: true }, hInvalid.deps);
      expect(invalidOutcome.failed).toBe(0);
      expect(hInvalid.reviewInputs).toHaveLength(1);
      expect(invalidOutcome.results[0]?.deltaOutcome).not.toBe('reused');
    } finally {
      rmSync(repo.repoDir, { recursive: true, force: true });
    }
  }, 30_000); // 출처: #41109 · synthetic git init + 25KB merge + CLI seam test bound
});
