// SIM-WORLD supervisors · REVIEW-DELTA-PR-OWN-DIFF (0.4.16 P1).
// 실측(12-15 · PR 46280 · OP cap-override 가 있는 r5 넘은 PR): the merge-only successor head was reviewed as `git diff <saved head>...<new head>`
// — that range IS the main commits the merge brought in. `--since-review a3f65261` on merge head 938232 sent 495 files (the PR's own
// diff is 25) and saved a FAIL whose 3 musts were all main files; `--full` on the next merge head 1f0f0082 was overwritten the same way
// (saved head 938232 → 61 main-only files) and the engine could not judge (delta-assessment-invalid).
// Proof through the real review entry (`runSelfReviewCliCommand`) on a real temp git repo (fake main advance + merge into the PR):
//   (a) merge-only head, explicit --since-review → delta 0: no model call, the saved verdict carries (C2)
//   (b) merge + fix — fix inside the merge commit (E1: resolution in a PR-own file) and fix committed after the merge → only the fix (C1 · C2)
//   (c) --full on the merge head → the PR-own diff (merge-base(head, main)..head): its file set = the PR's file set (C1) — also when the
//       review repository's origin/main is stale (FU ②: --full refreshes it before the read)
// FU (OP 12-15 · after #46544 install): `--since-review a3f65261` carried PASS to 1f0f0082 but saved nothing, and `--full` failed
// delta-assessment-invalid on the priors of the 938232 FAIL (its reviewer was shown main bytes). (d) a carry never lifts a later FAIL
// (valid or undetermined) — `--full` reviews the PR-own diff fresh when that FAIL was shown more than the PR-own change, and its
// verdict is saved (e) the identity carry takes the newest verdict of the PR-own diff (f) the land admission reads the same newest
// verdict — a FAIL of another head is overruled by the later clear (fail_blocks_head still binds one head) (g) a FAIL whose reviewer
// saw only the PR-own diff stays the --full delta base (no shopping) (h) a carry never overwrites a result saved for the head
// (l) a carried (승계·이월) result does not spend its head: the first --full is admitted and replaces it · the second is refused.
// REVIEW-CARRY-SAFETY-HOLES: (m · C1) a carried VALID FAIL on the head stays the --full delta base · (n · C2) a PASS after a FAIL on the
// same old head is never carried to the next merge head · (o · C3) an unmeasured identity never stores a carry.
// No shadow mode — this is the live review path.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReviewInput, ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import {
  identityCarriedReview, runSelfReviewCliCommand, type SelfReviewCliDeps, type SelfReviewCliOpts,
} from '../../../agent-substrate/self-review-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { createReviewIndex, LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, reviewAdmission, type ReviewAdmission } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type GitResult = { status: number | null; stdout: string; stderr: string };

const MAIN_ONLY_FILES = ['src/main-big.ts', 'apps/studio/main-csp.html'] as const;
// the PR changes pr-feature.ts and a Korean-named note, and deletes legacy-shell.ts
const PR_FILES = ['docs/설계-노트.md', 'src/legacy-shell.ts', 'src/pr-feature.ts'] as const;

export interface PrOwnDiffRepo {
  readonly dir: string;
  readonly mainTip: string;
  /** The PR head whose review is saved (PASS) and that OP's cap override names. */
  readonly oldHead: string;
  /** `git merge main` into oldHead — no PR-authored change. */
  readonly mergeOnly: string;
  /** `git merge main` with a PR-own fix inside the merge commit (E1). */
  readonly mergeWithFix: string;
  /** mergeOnly ⊕ a fix commit on top. */
  readonly mergeThenFix: string;
  /** The first main commit (an origin/main this stale misses what the merges brought in). */
  readonly mainBase: string;
  /** mergeOnly ⊕ main merged again (main moved once more) — the 1f0f0082 of #46280. */
  readonly mergeOnly2: string;
  /** mergeOnly2 ⊕ main merged a third time — a later head the identity carry decides for. */
  readonly mergeOnly3: string;
}

function gitIn(dir: string, args: readonly string[]): GitResult {
  const r = spawnSync('git', [...args], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export function buildPrOwnDiffRepo(root: string, seed: number): PrOwnDiffRepo {
  const origin = join(root, 'origin.git');
  const dir = join(root, 'repo');
  mkdirSync(origin, { recursive: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'studio'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  const must = (args: string[], cwd = dir) => {
    const r = gitIn(cwd, args);
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const put = (path: string, body: string) => writeFileSync(join(dir, path), body, 'utf8');
  must(['init', '-q', '--bare'], origin);
  must(['init', '-q', '-b', 'main']);
  must(['config', 'user.email', 'sim@example.invalid']);
  must(['config', 'user.name', 'SimKit']);
  must(['config', 'commit.gpgsign', 'false']);
  must(['config', 'core.quotePath', 'false']);
  put('src/base.ts', 'export const base = 1;\n');
  put('docs/설계-노트.md', '# 설계 노트\n');
  put('src/pr-feature.ts', 'export const v = "before";\nexport const kept = 1;\n');
  put('src/legacy-shell.ts', 'export const shell = "legacy";\n');
  must(['add', '-A']);
  must(['commit', '-q', '-m', 'base']);
  const mainBase = must(['rev-parse', 'HEAD']);
  // the PR's own change (the reviewed, saved head)
  must(['checkout', '-q', '-b', 'pr']);
  put('src/pr-feature.ts', `export const v = "pr-v1-${seed}";\nexport const kept = 1;\n`);
  must(['rm', '-q', 'src/legacy-shell.ts']);
  put('docs/설계-노트.md', '# 설계 노트\n\n검증 순서: 입력 → 이스케이프 → 실행\n');
  must(['commit', '-q', '-am', 'PR own change']);
  const oldHead = must(['rev-parse', 'HEAD']);
  // main moves on: a big unrelated file and a CSP page the PR never touched (the 46280 musts were about such files)
  must(['checkout', '-q', 'main']);
  put(MAIN_ONLY_FILES[0], Array.from({ length: 400 }, (_, i) => `export const mainLine_${i} = "${'m'.repeat(60)}";`).join('\n') + '\n');
  put(MAIN_ONLY_FILES[1], `<meta http-equiv="Content-Security-Policy" content="default-src 'self'">\n`);
  must(['add', '-A']);
  must(['commit', '-q', '-m', 'main moves']);
  const mainTip = must(['rev-parse', 'HEAD']);
  // (a) merge main into the PR — nothing PR-authored
  must(['checkout', '-q', '-b', 'merge-only', oldHead]);
  must(['merge', '-q', '--no-ff', '--no-edit', 'main']);
  const mergeOnly = must(['rev-parse', 'HEAD']);
  // (b · E1) merge main with a PR-own fix resolved inside the merge commit
  must(['checkout', '-q', '-b', 'merge-fix', oldHead]);
  must(['merge', '-q', '--no-ff', '--no-commit', 'main']);
  put('src/pr-feature.ts', `export const v = "pr-v2-fix-${seed}";\nexport const kept = 1;\n`);
  must(['add', 'src/pr-feature.ts']);
  must(['commit', '-q', '--no-edit', '-m', 'merge main + fix']);
  const mergeWithFix = must(['rev-parse', 'HEAD']);
  // (b) merge, then a fix commit
  must(['checkout', '-q', '-b', 'merge-then-fix', mergeOnly]);
  put('src/pr-feature.ts', `export const v = "pr-v2-fix-${seed}";\nexport const kept = 1;\n`);
  must(['commit', '-q', '-am', 'fix after merge']);
  const mergeThenFix = must(['rev-parse', 'HEAD']);
  // main moves twice more; the PR merges it each time (no PR-authored change)
  const mergeMainAgain = (from: string, branch: string, file: string): string => {
    must(['checkout', '-q', 'main']);
    put(file, `export const ${file.replace(/\W/gu, '_')} = ${seed};\n`);
    must(['add', '-A']);
    must(['commit', '-q', '-m', `main moves (${file})`]);
    must(['checkout', '-q', '-b', branch, from]);
    must(['merge', '-q', '--no-ff', '--no-edit', 'main']);
    return must(['rev-parse', 'HEAD']);
  };
  const mergeOnly2 = mergeMainAgain(mergeOnly, 'merge-only-2', 'src/main-second.ts');
  const mergeOnly3 = mergeMainAgain(mergeOnly2, 'merge-only-3', 'src/main-third.ts');
  must(['remote', 'add', 'origin', origin]);
  must(['push', '-q', 'origin', 'main']);
  must(['fetch', '-q', 'origin']);
  return { dir, mainTip, oldHead, mergeOnly, mergeWithFix, mergeThenFix, mainBase, mergeOnly2, mergeOnly3 };
}

/** Files named by `diff --git a/<path> b/<path>` headers. */
export function diffHeaderFiles(diff: string): string[] {
  return [...new Set([...diff.matchAll(/^diff --git a\/(\S+) b\//gmu)].map(m => m[1]!))].sort();
}

export interface PrOwnSceneRun {
  readonly failed: number;
  readonly results: ReadonlyArray<Record<string, unknown>>;
  /** Diffs the reviewer model was given (empty = no model call). */
  readonly reviewerDiffs: readonly string[];
  /** The intents (prior-finding lists included) the reviewer model was given. */
  readonly reviewerIntents: readonly string[];
  /** The review door's own log events (observation · e.g. `review.merge-only-delta`). */
  readonly events: ReadonlyArray<{ readonly event: string; readonly data: Record<string, unknown> }>;
}

export interface PrOwnStateRow { readonly file: string; readonly row: Record<string, unknown>; readonly mtimeAgoMs?: number }

/**
 * The 46280 shape for one PR: past the r5 cap (five earlier rounds) · the saved PASS of `repo.oldHead` · OP's cap override naming that
 * head · OP's over-cap allowlist. `extra` rows are written as saved review files (mtime set back by `mtimeAgoMs`).
 */
export function seedPrOwnState(root: string, repo: PrOwnDiffRepo, pr: number, key: string, extra: readonly PrOwnStateRow[] = []): string {
  const stateDir = join(root, `state-${pr}-${key}`);
  const resultsDir = join(stateDir, 'review-results');
  mkdirSync(resultsDir, { recursive: true });
  for (let i = 1; i <= 5; i += 1) {
    const h = String(i).repeat(40);
    writeFileSync(join(resultsDir, `prior-${pr}-${h.slice(0, 12)}.json`), JSON.stringify({ pr: String(pr), headCommit: h, reviewed: true, reviewedAt: i }));
  }
  const passFile = join(resultsDir, `pr-${pr}-${repo.oldHead.slice(0, 12)}.json`);
  writeFileSync(passFile, JSON.stringify({
    pr: String(pr), headCommit: repo.oldHead, reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [],
    requestedEngine: 'claude', respondedEngine: 'claude', reviewInputChars: 3200, reviewDurationMs: 2500, reviewedAt: 100,
    at: new Date(Date.now() - 7_200_000).toISOString(),
  }));
  // the PASS was saved two hours ago (a FAIL row saved after it is newer — the delta base `selectSavedReviewForDelta` picks)
  { const t = new Date(Date.now() - 7_200_000); utimesSync(passFile, t, t); }
  writeFileSync(join(resultsDir, `cap-override-${pr}.json`), JSON.stringify({ pr: String(pr), head: repo.oldHead,
    reason: 'OP authorized the follow-up review', use: 'initial-authorization' }));
  for (const { file, row, mtimeAgoMs } of extra) {
    const path = join(resultsDir, file);
    writeFileSync(path, JSON.stringify(row));
    if (mtimeAgoMs) { const t = new Date(Date.now() - mtimeAgoMs); utimesSync(path, t, t); }
  }
  writeFileSync(join(stateDir, 'traffic.json'), JSON.stringify({ reviewOverCapAllow: [pr] }));
  return stateDir;
}

/** One review of `head` through the real CLI entry, in a state root made by seedPrOwnState. */
export async function runPrOwnReview(stateDir: string, repo: PrOwnDiffRepo, pr: number, head: string,
  opts: Partial<SelfReviewCliOpts>): Promise<PrOwnSceneRun> {
  const traffic = join(stateDir, 'traffic.json');
  const git = (args: readonly string[]) => gitIn(repo.dir, args);
  const mergeBase = (a: string, b: string) => git(['merge-base', a, b]).stdout.trim();
  const reviewerDiffs: string[] = [];
  const reviewerIntents: string[] = [];
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  const deps: SelfReviewCliDeps = {
    reviewRepositoryPath: repo.dir,
    git: (args) => args[0] === 'ls-remote' ? { status: 0, stdout: `${head}\trefs/heads/pr\n`, stderr: '' } : git(args),
    gh: (args) => {
      if (args[0] === 'pr' && args[1] === 'view') {
        const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');
        const full: Record<string, unknown> = {
          headRefOid: head, isCrossRepository: false, headRefName: 'pr', baseRefName: 'main', baseRefOid: repo.mainTip, title: `PR ${pr}`, body: '',
          headRepositoryOwner: { login: 'sim' }, headRepository: { name: 'repo' }, url: `https://example.invalid/sim/repo/pull/${pr}`,
        };
        return { status: 0, stdout: JSON.stringify(Object.fromEntries(fields.filter(f => f in full).map(f => [f, full[f]]))), stderr: '' };
      }
      if (args[0] === 'pr' && args[1] === 'diff') return git(['diff', `${mergeBase(repo.mainTip, head)}..${head}`]);
      const compare = args[0] === 'api' ? /\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/u.exec(args[1] ?? '') : null;
      if (compare) {
        const [, from, to] = compare as unknown as [string, string, string];
        const mb = mergeBase(from, to);
        if (args.includes('Accept: application/vnd.github.diff')) return git(['diff', `${mb}..${to}`]);
        const rows = git(['rev-list', '--reverse', '--parents', `${mb}..${to}`]).stdout.trim().split('\n').filter(Boolean)
          .map(line => line.split(' ')).map(([sha, ...parents]) => ({ sha, parents: parents.map(p => ({ sha: p })) }));
        const status = from === to ? 'identical' : mb === from ? 'ahead' : 'diverged';
        return { status: 0, stdout: JSON.stringify({ status, merge_base_commit: { sha: mb }, ahead_by: rows.length, commits: rows }), stderr: '' };
      }
      return { status: 1, stdout: '', stderr: `sim gh: unexpected ${args.join(' ')}` };
    },
    reviewPullRequest: async (input: ReviewInput, llm): Promise<ReviewResult> => {
      reviewerDiffs.push(input.prDiff);
      reviewerIntents.push(input.phaseIntent);
      await llm('prompt');
      return { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [] };
    },
    renderReview: () => 'rendered',
    makeApiLlm: (model, o) => async () => { o?.onResolved?.('sim-provider', model); return 'VERDICT: PASS'; },
    makeAcpLlm: (o) => async () => { o.onResolved?.(`acp:${o.backend}`, o.model ?? o.backend); return 'VERDICT: PASS'; },
    registerSink: async () => {},
    log: (event, data) => { events.push({ event, data: data as Record<string, unknown> }); },
    info: () => {},
    error: () => {},
    print: () => {},
    now: (() => { let clock = 1_796_800_000_000; return () => (clock += 25); })(), // a review takes time (a 0 ms review is not reusable)
    envModel: () => 'sim-review-model',
    lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
    prHeadRetrySpent: () => null,
  };
  const previousConfigDir = getElanousConfigDirOverride();
  const previousTraffic = process.env.ELANOUS_TRAFFIC_SIGNAL;
  setElanousConfigDir(stateDir, 'programmatic');
  process.env.ELANOUS_TRAFFIC_SIGNAL = traffic;
  try {
    const outcome = await runSelfReviewCliCommand([String(pr)],
      { intent: 'REVIEW-DELTA-PR-OWN-DIFF sim', reviewerMix: null, json: true, noContextPack: true, ...opts }, deps);
    return { failed: outcome.failed, results: outcome.results, reviewerDiffs, reviewerIntents, events };
  } finally {
    if (previousTraffic === undefined) delete process.env.ELANOUS_TRAFFIC_SIGNAL;
    else process.env.ELANOUS_TRAFFIC_SIGNAL = previousTraffic;
    if (previousConfigDir) setElanousConfigDir(previousConfigDir, 'programmatic');
    else resetElanousConfigDir();
  }
}

/** seedPrOwnState ⊕ runPrOwnReview in a fresh state root per call. */
export async function reviewPrOwnScene(root: string, repo: PrOwnDiffRepo, pr: number, head: string,
  opts: Partial<SelfReviewCliOpts>): Promise<PrOwnSceneRun> {
  return runPrOwnReview(seedPrOwnState(root, repo, pr, `${head.slice(0, 8)}-${opts.full ? 'full' : 'since'}`), repo, pr, head, opts);
}

/** The saved review file of `head` in a state root (null = none). */
export function savedPrOwnRow(stateDir: string, pr: number, head: string): Record<string, unknown> | null {
  const path = join(stateDir, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, 'utf8').trim().split('\n')[0] ?? '';
  const parsed = JSON.parse(text) as unknown;
  return (Array.isArray(parsed) ? parsed[0] : parsed) as Record<string, unknown>;
}

/**
 * A security FAIL saved on `head` after the oldHead PASS (non-classified row). `shown` = the files its reviewer was shown: the 46280 FAIL
 * was shown 495 files where the head's PR-own diff is 25 (range-contaminated — it judged main bytes); a valid FAIL was shown ≤ the PR-own files.
 */
export function securityFailRow(pr: number, head: string, shown: number, cites: 'main' | 'own' = shown > 1 ? 'main' : 'own',
  file = `pr-${pr}-${head.slice(0, 12)}.json`): PrOwnStateRow {
  const must = cites === 'main' ? '`apps/studio/main-csp.html` 의 CSP 가 default-src self 만 허용해 새 요청을 막는다'
    : '`pr-feature.ts` 의 새 값이 검증 없이 셸 인자로 들어간다';
  return { file, mtimeAgoMs: 3_600_000, row: {
    pr: String(pr), headCommit: head, reviewed: true, verdict: 'fail', mustFix: [must], shouldFix: [], securityFindings: [must],
    requestedEngine: 'claude', respondedEngine: 'claude', reviewInputChars: 1_851_927, reviewDurationMs: 67_412,
    evidence: 'saved-review-delta', prDiffFiles: shown, at: new Date(Date.now() - 3_600_000).toISOString(),
  } };
}
/** The 46280 FAIL: a merge head reviewed on main bytes (495 files shown · the PR-own diff has 1 here). */
export const mainFileFailRow = (pr: number, head: string): PrOwnStateRow => securityFailRow(pr, head, 495);
/** The 07:37 row of #46280: the older FAIL carried onto `head` and saved as its result (`liveModelCalls: 0` · deltaOutcome reused).
 *  `valid` = the source FAIL's reviewer saw only the PR-own diff (1 file · a PR-own must) instead of main bytes. */
export function carriedFailRowOf(pr: number, head: string, fromHead: string, valid = false): PrOwnStateRow {
  const base = (valid ? securityFailRow(pr, fromHead, 1) : mainFileFailRow(pr, fromHead)).row;
  return { file: `pr-${pr}-${head.slice(0, 12)}.json`, mtimeAgoMs: 30_000, row: { ...base, headCommit: head, currentHeadCommit: head,
    stale: false, liveModelCalls: 0, modelStarted: false, deltaOutcome: 'reused', reusedFromHead: fromHead,
    reusedReviewFile: `pr-${pr}-${fromHead.slice(0, 12)}.json` } };
}
/** A PASS saved for `head` (reviewed · reusable) `agoMs` ago — e.g. a forbidden FAIL→PASS on one head. */
export const passRowOf = (pr: number, head: string, agoMs: number, file = `pass-${pr}-${head.slice(0, 12)}.json`): PrOwnStateRow => ({ file, mtimeAgoMs: agoMs, row: {
  pr: String(pr), headCommit: head, reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [], requestedEngine: 'claude',
  respondedEngine: 'claude', reviewInputChars: 3200, reviewDurationMs: 2500, at: new Date(Date.now() - agoMs).toISOString(),
} });
/** A WARN already saved as `head`'s result (reviewed · reusable) — a carry must leave it as it is. */
export const warnRowOf = (pr: number, head: string): PrOwnStateRow => ({ file: `pr-${pr}-${head.slice(0, 12)}.json`, mtimeAgoMs: 60_000, row: {
  pr: String(pr), headCommit: head, reviewed: true, verdict: 'warn', mustFix: [], shouldFix: ['an edge'], requestedEngine: 'claude',
  respondedEngine: 'claude', reviewInputChars: 3200, reviewDurationMs: 2500, at: new Date(Date.now() - 60_000).toISOString(),
} });

/** The land admission of `head` (the shipped review-hold policy · the real review index of the state root · the real identity door). */
export function landAdmissionOf(stateDir: string, repo: PrOwnDiffRepo, pr: number, head: string): ReviewAdmission {
  const identity = createReceiptIdentity({ git: gitAt(repo.dir), policy: () => loadReceiptIdentityPolicy() });
  const policy = { ...loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE), absenceDelegation: null };
  const reviews = createReviewIndex(stateDir, () => true)(pr);
  return reviewAdmission({ pr, head, title: `PR ${pr}`, labels: [], files: ['src/pr-feature.ts'], landHold: null,
    pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 3 }, postLand: false, reviews, waivers: [],
    carries: (kind, oldHead) => identity.carries(kind, oldHead, head) }, policy);
}

/** The identity carry's pick for `head` in a state root (null = nothing carried). */
export function identityPickOf(stateDir: string, repo: PrOwnDiffRepo, pr: number, head: string): { fromHead: string; kind: string; verdict: unknown } | null {
  const carried = identityCarriedReview(String(pr), head, { reviewRepositoryPath: repo.dir }, stateDir);
  return carried ? { fromHead: carried.fromHead, kind: carried.kind, verdict: carried.row.verdict } : null;
}

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff.slice(0, 2000) : JSON.stringify(diff).slice(0, 2000),
});

const mainFileIn = (diff: string) => MAIN_ONLY_FILES.find(file => diff.includes(file));

export async function runReviewDeltaPrOwnDiff(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'review-delta-pr-own-diff');
  mkdirSync(root, { recursive: true });
  const repo = buildPrOwnDiffRepo(root, ctx.seed);
  const pr = 46000 + (ctx.seed % 900);
  const since = repo.oldHead.slice(0, 12);

  // (a) merge-only head · --since-review <saved head> → delta 0: no model call, the saved PASS carries
  const a = await reviewPrOwnScene(root, repo, pr, repo.mergeOnly, { sinceReview: since });
  if (a.reviewerDiffs.length) return fail('a-merge-only-reviewed', { files: a.reviewerDiffs.map(diffHeaderFiles), main: a.reviewerDiffs.map(mainFileIn) });
  const aRow = a.results[0] ?? {};
  if (a.failed !== 0 || aRow.deltaOutcome !== 'reused' || aRow.verdict !== 'pass' || aRow.reusedFromHead !== repo.oldHead || aRow.headCommit !== repo.mergeOnly) {
    return fail('a-merge-only-not-carried', { failed: a.failed, row: aRow });
  }

  // (b · E1) merge with the fix inside the merge commit → the reviewer sees the fix, not one main file
  const b1 = await reviewPrOwnScene(root, repo, pr, repo.mergeWithFix, { sinceReview: since });
  if (b1.reviewerDiffs.length !== 1) return fail('b-merge-fix-not-reviewed-once', b1);
  if (mainFileIn(b1.reviewerDiffs[0]!)) return fail('b-merge-fix-main-file-in-delta', { main: mainFileIn(b1.reviewerDiffs[0]!), chars: b1.reviewerDiffs[0]!.length });
  if (!b1.reviewerDiffs[0]!.includes(`pr-v2-fix-${ctx.seed}`)) return fail('b-merge-fix-fix-missing', b1.reviewerDiffs[0]!);

  // (b) merge, then a fix commit → only the fix commit
  const b2 = await reviewPrOwnScene(root, repo, pr, repo.mergeThenFix, { sinceReview: since });
  if (b2.reviewerDiffs.length !== 1) return fail('b-merge-then-fix-not-reviewed-once', b2);
  if (mainFileIn(b2.reviewerDiffs[0]!)) return fail('b-merge-then-fix-main-file-in-delta', { main: mainFileIn(b2.reviewerDiffs[0]!) });
  if (!b2.reviewerDiffs[0]!.includes(`pr-v2-fix-${ctx.seed}`)) return fail('b-merge-then-fix-fix-missing', b2.reviewerDiffs[0]!);

  // (c) --full on the merge head → the PR-own diff: file set = the PR's file set (never the saved head as diff base) — with the review
  //     repository's origin/main left stale (before the main commits the merge brought in)
  gitIn(repo.dir, ['update-ref', 'refs/remotes/origin/main', repo.mainBase]);
  const c = await reviewPrOwnScene(root, repo, pr, repo.mergeOnly, { full: true });
  if (c.reviewerDiffs.length !== 1) return fail('c-full-not-reviewed-once', c);
  const cFiles = diffHeaderFiles(c.reviewerDiffs[0]!);
  if (JSON.stringify(cFiles) !== JSON.stringify([...PR_FILES])) return fail('c-full-not-pr-own-diff', { files: cFiles, pr: PR_FILES });

  // (d) the 46280 sequence: the merge head mergeOnly holds a FAIL whose reviewer was shown main bytes (495 files · undetermined) ·
  //     `--since-review <older PASS head>` on the next merge head mergeOnly2 → refused (a later FAIL stands · nothing saved) ·
  //     `--full` on mergeOnly2 → a fresh PR-own review (that FAIL is not its delta base) → its PASS is saved as mergeOnly2's result
  gitIn(repo.dir, ['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  const fu = seedPrOwnState(root, repo, pr, 'fu', [mainFileFailRow(pr, repo.mergeOnly)]);
  const d1 = await runPrOwnReview(fu, repo, pr, repo.mergeOnly2, { sinceReview: since, save: 'pr' });
  if (d1.results[0]?.refusal !== 'newer-fail' || d1.reviewerDiffs.length || savedPrOwnRow(fu, pr, repo.mergeOnly2)) {
    return fail('d-carry-over-later-fail', { row: d1.results[0], saved: savedPrOwnRow(fu, pr, repo.mergeOnly2) });
  }
  const d2 = await runPrOwnReview(fu, repo, pr, repo.mergeOnly2, { full: true });
  const fresh = savedPrOwnRow(fu, pr, repo.mergeOnly2);
  if (d2.reviewerDiffs.length !== 1 || JSON.stringify(diffHeaderFiles(d2.reviewerDiffs[0]!)) !== JSON.stringify([...PR_FILES])
    || d2.reviewerIntents.some(intent => intent.includes('main-csp.html')) || !d2.events.some(e => e.event === 'review.full-fresh')) {
    return fail('d-full-not-fresh-pr-own', { diffs: d2.reviewerDiffs.map(diffHeaderFiles), events: d2.events.map(e => e.event) });
  }
  if (!fresh || fresh.verdict !== 'pass' || fresh.headCommit !== repo.mergeOnly2) return fail('d-full-verdict-not-saved', fresh ?? d2.results[0]);
  // (e) a later merge head: the identity carry takes the newest verdict of the PR-own diff — the fresh PASS, not the older FAIL
  const pick = identityPickOf(fu, repo, pr, repo.mergeOnly3);
  if (!pick || pick.fromHead !== repo.mergeOnly2 || pick.verdict !== 'pass') return fail('e-identity-carry-not-newest', pick);
  // (f) the land admission of mergeOnly2 reads the same newest verdict (the older FAIL of another head is overruled)
  const land = landAdmissionOf(fu, repo, pr, repo.mergeOnly2);
  if (!land.admit) return fail('f-land-carries-older-fail', land);
  // (g) a FAIL whose reviewer saw only the PR-own diff, saved after the PASS: the carry is refused · --full keeps it as the delta base
  //     (its prior must be judged — a reply that judges nothing saves nothing) · the land still blocks
  const valid = seedPrOwnState(root, repo, pr, 'valid-fail', [securityFailRow(pr, repo.mergeOnly, 1)]);
  const g = await runPrOwnReview(valid, repo, pr, repo.mergeOnly2, { sinceReview: since, save: 'pr' });
  if (g.results[0]?.refusal !== 'newer-fail' || g.reviewerDiffs.length || savedPrOwnRow(valid, pr, repo.mergeOnly2)) {
    return fail('g-fail-lifted-by-carry', { row: g.results[0], saved: savedPrOwnRow(valid, pr, repo.mergeOnly2) });
  }
  const gFull = await runPrOwnReview(valid, repo, pr, repo.mergeOnly2, { full: true });
  if (gFull.events.some(e => e.event === 'review.full-fresh') || savedPrOwnRow(valid, pr, repo.mergeOnly2)?.verdict === 'pass') {
    return fail('g-full-dropped-valid-fail', { events: gFull.events.map(e => e.event), row: gFull.results[0] });
  }
  const landValid = landAdmissionOf(valid, repo, pr, repo.mergeOnly2);
  if (landValid.admit) return fail('g-land-admits-over-valid-fail', landValid);
  // (l) a head whose saved result is a CARRIED FAIL (the 07:37 row of #46280 · no model ran on it): its first `--full` is admitted and its
  //     verdict replaces the carried one · a second `--full` on the head is refused by the same-head rule as ever
  const carried = seedPrOwnState(root, repo, pr, 'carried-head', [mainFileFailRow(pr, repo.mergeOnly), carriedFailRowOf(pr, repo.mergeOnly2, repo.mergeOnly)]);
  const l1 = await runPrOwnReview(carried, repo, pr, repo.mergeOnly2, { full: true });
  const lSaved = savedPrOwnRow(carried, pr, repo.mergeOnly2);
  if (l1.reviewerDiffs.length !== 1 || lSaved?.verdict !== 'pass' || lSaved.liveModelCalls === 0) return fail('l-carried-head-spent', { row: l1.results[0], saved: lSaved?.verdict });
  const l2 = await runPrOwnReview(carried, repo, pr, repo.mergeOnly2, { full: true });
  if (l2.reviewerDiffs.length || l2.results[0]?.capRefusalReason !== 'same-head-spent') return fail('l-second-full-not-spent', l2.results[0]);
  // REVIEW-CARRY-SAFETY-HOLES
  // (m · C1) a carried VALID FAIL on the head stays the --full delta base (its must must be judged — a reply judging nothing saves no PASS)
  const validCarried = seedPrOwnState(root, repo, pr, 'valid-carried', [securityFailRow(pr, repo.mergeOnly, 1), carriedFailRowOf(pr, repo.mergeOnly2, repo.mergeOnly, true)]);
  const m = await runPrOwnReview(validCarried, repo, pr, repo.mergeOnly2, { full: true });
  if (m.events.some(e => e.event === 'review.full-fresh') || savedPrOwnRow(validCarried, pr, repo.mergeOnly2)?.verdict === 'pass') {
    return fail('m-valid-carried-fail-dropped-by-full', { events: m.events.map(e => e.event), row: m.results[0] });
  }
  // (n · C2) FAIL then PASS on the old head (forbidden on one head): the next merge head carries the FAIL · a carry from that PASS is refused
  const reshop = seedPrOwnState(root, repo, pr, 'reshop', [securityFailRow(pr, repo.mergeOnly, 1), passRowOf(pr, repo.mergeOnly, 600_000)]);
  const nPick = identityPickOf(reshop, repo, pr, repo.mergeOnly2);
  if (nPick?.kind !== 'review-fail' || nPick.fromHead !== repo.mergeOnly) return fail('n-pass-after-fail-carried', nPick);
  const n = await runPrOwnReview(reshop, repo, pr, repo.mergeOnly2, { sinceReview: repo.mergeOnly.slice(0, 12) });
  if (savedPrOwnRow(reshop, pr, repo.mergeOnly2)?.verdict === 'pass') return fail('n-pass-after-fail-stored', n.results[0]);
  // (o · C3) a later FAIL whose identity cannot be measured (its head is not readable) → the carry is not stored («identity unmeasured»)
  const gone = 'f'.repeat(40);
  const unmeasured = seedPrOwnState(root, repo, pr, 'unmeasured', [securityFailRow(pr, gone, 1)]);
  const o = await runPrOwnReview(unmeasured, repo, pr, repo.mergeOnly2, { sinceReview: since });
  if (savedPrOwnRow(unmeasured, pr, repo.mergeOnly2) || !o.events.some(e => e.event === 'review.carried-not-saved' && e.data.reason === 'identity-unmeasured')) {
    return fail('o-unmeasured-carry-stored', { saved: savedPrOwnRow(unmeasured, pr, repo.mergeOnly2)?.verdict, events: o.events.map(e => e.event) });
  }
  // (h) a result already saved for the head (a WARN here) is never overwritten by a carry — neither canonical nor a named --save copy
  const same = seedPrOwnState(root, repo, pr, 'same-head', [warnRowOf(pr, repo.mergeOnly2)]);
  await runPrOwnReview(same, repo, pr, repo.mergeOnly2, { sinceReview: since, save: 'audit' });
  const canonical = savedPrOwnRow(same, pr, repo.mergeOnly2);
  const audit = existsSync(join(same, 'review-results', `audit-${pr}-${repo.mergeOnly2.slice(0, 12)}.json`));
  if (canonical?.verdict !== 'warn' || audit) return fail('h-head-result-overwritten', { canonical: canonical?.verdict, audit });

  ctx.recorder.event('review-delta-pr-own-diff:ok', { seed: ctx.seed, a: 'carried', b1: 'fix-only', b2: 'fix-only', cFiles: cFiles.length,
    d: 'refused-then-full', e: pick.fromHead.slice(0, 12), f: land.via });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-DELTA-PR-OWN-DIFF',
    title: 'Delta review compares the two PR-own diffs — a merge-only head carries the verdict (delta 0), merge+fix reviews only the fix, --full reviews the PR-own diff; the main commits merged in between are never reviewed',
    run: runReviewDeltaPrOwnDiff,
  },
];
