import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import type { SimWorldScenarioContext } from '../types.js';
import {
  buildPrOwnDiffRepo, diffHeaderFiles, identityPickOf, landAdmissionOf, mainFileFailRow, reviewPrOwnScene, runPrOwnReview, savedPrOwnRow,
  carriedFailRowOf, passRowOf, securityFailRow, seedPrOwnState, simWorldScenarios, warnRowOf, type PrOwnDiffRepo,
} from './REVIEW-DELTA-PR-OWN-DIFF.js';

// REVIEW-DELTA-PR-OWN-DIFF — each scene on its own so a regression names the scene. The 46280 shape: past the r5 cap, OP's cap override
// names the saved PASS head, the new head merges main (a fake main advance with main-only files) into the PR.
let root: string;
let repo: PrOwnDiffRepo;
const PR = 46280;
const MAIN_ONLY = ['src/main-big.ts', 'apps/studio/main-csp.html'];
const git = (...args: string[]) => spawnSync('git', ['-C', repo.dir, ...args], { encoding: 'utf8' });

const scratchRoot = (prefix: string) => mkdtempSync(join(isInsideOpsRoot(join(tmpdir(), `${prefix}probe`)) ? '/tmp' : tmpdir(), prefix));

beforeAll(() => {
  root = scratchRoot('review-delta-pr-own-diff-');
  repo = buildPrOwnDiffRepo(root, 3);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('(a) merge-only head with --since-review <saved head> → delta 0: no model call, the saved PASS carries to the new head', async () => {
  const run = await reviewPrOwnScene(root, repo, PR, repo.mergeOnly, { sinceReview: repo.oldHead.slice(0, 12) });
  expect(run.reviewerDiffs.map(diffHeaderFiles)).toEqual([]);
  expect(run.failed).toBe(0);
  expect(run.results[0]).toMatchObject({ verdict: 'pass', deltaOutcome: 'reused', reusedFromHead: repo.oldHead, headCommit: repo.mergeOnly,
    liveModelCalls: 0, deltaHeal: { cause: 'delta-no-authored-change', prescription: 'reuse-saved-verdict' } });
}, 60_000);

test('(b · E1) merge with a PR-own fix inside the merge commit → only the fix is reviewed, no main file', async () => {
  const run = await reviewPrOwnScene(root, repo, PR, repo.mergeWithFix, { sinceReview: repo.oldHead.slice(0, 12) });
  expect(run.reviewerDiffs).toHaveLength(1);
  const diff = run.reviewerDiffs[0]!;
  for (const file of MAIN_ONLY) expect(diff).not.toContain(file);
  expect(diff).toContain('pr-v2-fix-3');
  expect(diff).toContain('src/pr-feature.ts');
}, 60_000);

test('(b) merge, then a fix commit → only the fix is reviewed (pure-fix delta unchanged)', async () => {
  const run = await reviewPrOwnScene(root, repo, PR, repo.mergeThenFix, { sinceReview: repo.oldHead.slice(0, 12) });
  expect(run.reviewerDiffs).toHaveLength(1);
  const diff = run.reviewerDiffs[0]!;
  for (const file of MAIN_ONLY) expect(diff).not.toContain(file);
  expect(diffHeaderFiles(diff)).toEqual(['src/pr-feature.ts']);
  expect(diff).toContain('pr-v2-fix-3');
}, 60_000);

test('(c) --full on the merge head → the PR-own diff (merge-base(head, main)..head): file count = the PR file count · also from a stale origin/main', async () => {
  // FU ②: the review repository's tracking ref is behind the main commits the merge brought in
  expect(git('update-ref', 'refs/remotes/origin/main', repo.mainBase).status).toBe(0);
  const run = await reviewPrOwnScene(root, repo, PR, repo.mergeOnly, { full: true });
  expect(run.reviewerDiffs).toHaveLength(1);
  expect(diffHeaderFiles(run.reviewerDiffs[0]!)).toEqual(['docs/설계-노트.md', 'src/legacy-shell.ts', 'src/pr-feature.ts']);
  // the saved head is never the diff base · the door says which PR-own diff it kept · origin/main was refreshed first
  expect(run.results[0]?.diffBaseCommit).toBe(repo.mainTip);
  expect(run.events.find(row => row.event === 'review.merge-only-delta')?.data).toMatchObject({ source: 'pr-own-full-diff', base: repo.oldHead });
  expect(run.events.find(row => row.event === 'review.full-main-refresh')?.data).toMatchObject({ status: 0 });
}, 60_000);

test('(d·e·f) r6: a carry never lifts a later FAIL — `--full` reviews the PR-own diff fresh past an undetermined FAIL, its PASS is saved → identity carry and land read it', async () => {
  expect(git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main').status).toBe(0);
  const state = seedPrOwnState(root, repo, PR, 'fu-test', [mainFileFailRow(PR, repo.mergeOnly)]);
  // before: the land blocks the next merge head on the older FAIL (the 46280 state at 06:34)
  expect(landAdmissionOf(state, repo, PR, repo.mergeOnly2)).toMatchObject({ admit: false, cls: 'review-fail' });
  // (d1) `--since-review <older PASS>` → refused: a later FAIL of this PR-own diff stands (its reviewer saw main bytes — undetermined, not void)
  const carry = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { sinceReview: repo.oldHead.slice(0, 12), save: 'pr' });
  expect(carry.reviewerDiffs).toHaveLength(0);
  expect(carry.results[0]).toMatchObject({ reviewed: false, refusal: 'newer-fail', standingFailHead: repo.mergeOnly });
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)).toBeNull();
  // (d2) `--full` → fresh PR-own review: that FAIL is not its delta base (no main-file prior), the PR-own diff only, the verdict saved
  const full = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { full: true });
  expect(full.reviewerDiffs).toHaveLength(1);
  expect(diffHeaderFiles(full.reviewerDiffs[0]!)).toEqual(['docs/설계-노트.md', 'src/legacy-shell.ts', 'src/pr-feature.ts']);
  expect(full.reviewerIntents.join('\n')).not.toContain('main-csp.html');
  expect(full.events.find(row => row.event === 'review.full-fresh')?.data).toMatchObject({ basedOn: repo.mergeOnly, reason: 'base-shown-beyond-own-diff' });
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)).toMatchObject({ verdict: 'pass', headCommit: repo.mergeOnly2, reviewedDiffScope: 'pr-own' });
  // (e) a later merge head carries the newest verdict of the PR-own diff (the fresh PASS), not the older FAIL
  expect(identityPickOf(state, repo, PR, repo.mergeOnly3)).toEqual({ fromHead: repo.mergeOnly2, kind: 'review-clear', verdict: 'pass' });
  // (f) the land admission of mergeOnly2 clears
  expect(landAdmissionOf(state, repo, PR, repo.mergeOnly2)).toMatchObject({ admit: true });
}, 120_000);

test('(g) r6: a FAIL whose reviewer saw only the PR-own diff — the carry is refused · --full keeps it as the delta base (a reply judging nothing saves nothing) · land still FAIL', async () => {
  expect(git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main').status).toBe(0);
  const state = seedPrOwnState(root, repo, PR, 'valid-fail-test', [securityFailRow(PR, repo.mergeOnly, 1)]);
  const run = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { sinceReview: repo.oldHead.slice(0, 12), save: 'pr' });
  expect(run.reviewerDiffs).toHaveLength(0);
  expect(run.failed).toBe(1);
  expect(run.results[0]).toMatchObject({ reviewed: false, refusal: 'newer-fail', standingFailHead: repo.mergeOnly });
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)).toBeNull();
  const full = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { full: true });
  expect(full.events.some(row => row.event === 'review.full-fresh')).toBe(false);
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)?.verdict).not.toBe('pass');
  expect(landAdmissionOf(state, repo, PR, repo.mergeOnly2)).toMatchObject({ admit: false, cls: 'review-fail' });
}, 120_000);

test('(h) a result already saved for the head (a WARN) is never overwritten by a carry — no canonical change, no named --save copy', async () => {
  const state = seedPrOwnState(root, repo, PR, 'same-head-test', [warnRowOf(PR, repo.mergeOnly2)]);
  const run = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { sinceReview: repo.oldHead.slice(0, 12), save: 'audit' });
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)).toMatchObject({ verdict: 'warn' });
  expect(existsSync(join(state, 'review-results', `audit-${PR}-${repo.mergeOnly2.slice(0, 12)}.json`))).toBe(false);
  expect(run.events.find(row => row.event === 'review.carried-not-saved')?.data).toMatchObject({ reason: 'head-result-exists' });
}, 120_000);

test('(l) r6: a carried (승계·이월) FAIL saved on the head does not spend it — the first --full runs and replaces it · the second --full is same-head-spent', async () => {
  expect(git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main').status).toBe(0);
  const state = seedPrOwnState(root, repo, PR, 'carried-head-test', [mainFileFailRow(PR, repo.mergeOnly), carriedFailRowOf(PR, repo.mergeOnly2, repo.mergeOnly)]);
  const first = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { full: true });
  expect(first.reviewerDiffs).toHaveLength(1);
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)).toMatchObject({ verdict: 'pass', headCommit: repo.mergeOnly2 });
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)?.liveModelCalls).not.toBe(0);
  expect(landAdmissionOf(state, repo, PR, repo.mergeOnly2)).toMatchObject({ admit: true });
  const second = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { full: true });
  expect(second.reviewerDiffs).toHaveLength(0);
  expect(second.results[0]).toMatchObject({ capRefusalReason: 'same-head-spent' });
}, 120_000);

test('(m · C1) REVIEW-CARRY-SAFETY-HOLES: a carried VALID FAIL on the head stays the --full delta base — no fresh review, no PASS stored, land still FAIL', async () => {
  expect(git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main').status).toBe(0);
  const state = seedPrOwnState(root, repo, PR, 'valid-carried-test', [securityFailRow(PR, repo.mergeOnly, 1), carriedFailRowOf(PR, repo.mergeOnly2, repo.mergeOnly, true)]);
  const run = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { full: true });
  expect(run.events.some(row => row.event === 'review.full-fresh')).toBe(false);
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)?.verdict).not.toBe('pass');
  expect(landAdmissionOf(state, repo, PR, repo.mergeOnly2)).toMatchObject({ admit: false });
}, 120_000);

test('(n · C2) REVIEW-CARRY-SAFETY-HOLES: FAIL then PASS on the old head — the next merge head carries the FAIL · `--since-review <that head>` stores no PASS', async () => {
  expect(git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main').status).toBe(0);
  const state = seedPrOwnState(root, repo, PR, 'reshop-test', [securityFailRow(PR, repo.mergeOnly, 1), passRowOf(PR, repo.mergeOnly, 600_000)]);
  expect(identityPickOf(state, repo, PR, repo.mergeOnly2)).toMatchObject({ fromHead: repo.mergeOnly, kind: 'review-fail' });
  const run = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { sinceReview: repo.mergeOnly.slice(0, 12) });
  expect(run.results[0]).toMatchObject({ refusal: 'newer-fail', standingFailHead: repo.mergeOnly });
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)).toBeNull();
  expect(landAdmissionOf(state, repo, PR, repo.mergeOnly2)).toMatchObject({ admit: false, cls: 'review-fail' });
}, 120_000);

test('(o · C3) REVIEW-CARRY-SAFETY-HOLES: a later FAIL whose identity cannot be measured → the carry is not stored («identity unmeasured»)', async () => {
  const state = seedPrOwnState(root, repo, PR, 'unmeasured-test', [securityFailRow(PR, 'f'.repeat(40), 1)]);
  const run = await runPrOwnReview(state, repo, PR, repo.mergeOnly2, { sinceReview: repo.oldHead.slice(0, 12) });
  expect(savedPrOwnRow(state, PR, repo.mergeOnly2)).toBeNull();
  expect(run.events.find(row => row.event === 'review.carried-not-saved')?.data).toMatchObject({ reason: 'identity-unmeasured' });
}, 120_000);

test('(f) land admission boundary: a newer clear on another head overrules an older FAIL · fail_blocks_head still binds one head · a newer FAIL still blocks', () => {
  const policy = { ...loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE), absenceDelegation: null };
  const H0 = 'a'.repeat(40); const H1 = 'b'.repeat(40);
  const ALL: ReviewHoldFacts['carries'] = () => ({ same: true, via: 'patch-id', patchId: 'p'.repeat(40) });
  const facts = (reviews: ReviewHoldFacts['reviews']): ReviewHoldFacts => ({ pr: PR, head: H1, title: 't', labels: [], files: ['src/x.ts'],
    landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 3 }, postLand: false, reviews, waivers: [], carries: ALL });
  const fail = (head: string, at: string) => ({ head, verdict: 'fail', reviewer: 'terra', at, security: 1, must: 1 });
  const pass = (head: string, at: string) => ({ head, verdict: 'pass', reviewer: 'terra', at, security: 0, must: 0 });
  expect(reviewAdmission(facts([fail(H0, '2026-12-14T19:55:05Z'), pass(H1, '2026-12-14T21:40:45Z')]), policy)).toMatchObject({ admit: true });
  expect(reviewAdmission(facts([fail(H1, '2026-12-14T19:55:05Z'), pass(H1, '2026-12-14T21:40:45Z')]), policy)).toMatchObject({ admit: false, cls: 'review-fail' });
  expect(reviewAdmission(facts([fail(H0, '2026-12-14T19:55:05Z'), pass(H0, '2026-12-14T21:40:45Z')]), policy)).toMatchObject({ admit: false, cls: 'review-fail' });
  expect(reviewAdmission(facts([pass(H1, '2026-12-14T19:55:05Z'), fail(H0, '2026-12-14T21:40:45Z')]), policy)).toMatchObject({ admit: false, cls: 'review-fail' });
});

test('supervisors/REVIEW-DELTA-PR-OWN-DIFF sim scenario passes and matches its shard', async () => {
  const repoRoot = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(repoRoot, 'src/ux-sim/worlds/packs/supervisors/REVIEW-DELTA-PR-OWN-DIFF.yaml'), 'utf8');
  expect(pack).toContain('id: REVIEW-DELTA-PR-OWN-DIFF');
  const expectDoc = JSON.parse(readFileSync(join(repoRoot, 'src/ux-sim/worlds/expect/supervisors/REVIEW-DELTA-PR-OWN-DIFF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/REVIEW-DELTA-PR-OWN-DIFF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['REVIEW-DELTA-PR-OWN-DIFF']);
  const universeRoot = scratchRoot('sim-review-delta-pr-own-diff-');
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'REVIEW-DELTA-PR-OWN-DIFF', seed: 7, engine: 'graph',
      universeRoot, recorder: { event: () => {} }, random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 180_000);
