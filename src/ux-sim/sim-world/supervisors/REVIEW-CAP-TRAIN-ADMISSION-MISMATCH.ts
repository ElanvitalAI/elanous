import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { greenIntakeReviewOverCap, reviewRoundSame } from '../../../agent-substrate/self-review-cli.js';
import { createReviewIndex, loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../../kit/receipt-identity/index.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { buildPrOwnDiffRepo, runPrOwnReview } from './REVIEW-DELTA-PR-OWN-DIFF.js';

// #46386: closed at 3bab1b1a, PASS 8f064796, merge 341f4df6. Use real objects for both sides of the carry.
export async function replayCap(root: string, seed: number) {
  const pr = 46386;
  const repo = buildPrOwnDiffRepo(root, seed);
  const same = reviewRoundSame({ reviewRepositoryPath: repo.dir })!;
  const git = gitAt(repo.dir);
  const commit = (args: string[]) => {
    const result = git(args);
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  // Build a clean PR branch on mainBase without deleting tracked .ts files so unmodified identity.carries evaluates mainOverlap directly.
  commit(['checkout', '-q', '--detach', repo.mainBase]);
  writeFileSync(join(repo.dir, 'src/pr-feature.ts'), `export const feature = ${seed + 100};\n`);
  commit(['add', 'src/pr-feature.ts']);
  commit(['commit', '-qm', 'clean PR change']);
  const cleanOldHead = commit(['rev-parse', 'HEAD']);
  commit(['merge', '-q', '--no-edit', repo.mainTip]);
  const cleanMergeOnly = commit(['rev-parse', 'HEAD']);
  const file = 'src/new-change.ts';
  writeFileSync(join(repo.dir, file), 'export const changed = true;\n');
  commit(['add', file]);
  commit(['commit', '-qm', 'new PR file']);
  const head = commit(['rev-parse', 'HEAD']);
  const core = 'Concurrent writes lose data';
  const seedRounds = (open: boolean) => {
    const state = join(root, open ? 'open' : 'closed');
    const dir = join(state, 'review-results');
    mkdirSync(dir, { recursive: true });
    const heads = Array.from({ length: REVIEW_CAP_R5_LIMIT }, (_, i) => (i + 1).toString(16).padEnd(cleanOldHead.length, '0'));
    heads[0] = repo.mainBase;
    heads[heads.length - 2] = '3bab1b1a'.padEnd(cleanOldHead.length, '0');
    heads[heads.length - 1] = cleanOldHead;
    const r1Eval = { v: 1, pr, head: heads[0], core: [{ text: core }], edges: [] };
    heads.forEach((h, i) => {
      const mustFix = open || i < heads.length - 2 ? [core] : [];
      const path = join(dir, `pr-${pr}-${h.slice(0, 12)}.json`);
      writeFileSync(path, JSON.stringify({
        pr: String(pr), headCommit: h, reviewed: true, reviewedAt: i, at: new Date(i).toISOString(),
        verdict: mustFix.length ? 'fail' : 'pass', mustFix, securityFindings: mustFix, shouldFix: [], r1Eval, r1Gate: { open: mustFix },
        reviewInputChars: 3200, reviewDurationMs: 2500,
      }));
      utimesSync(path, i + 1, i + 1);
    });
    return state;
  };
  const closed = seedRounds(false);
  const open = seedRounds(true);
  const capped = (state: string, h: string) => greenIntakeReviewOverCap(pr, h, state, { same });
  const policy = loadReviewHoldPolicy();
  const identity = createReceiptIdentity({ git, policy: loadReceiptIdentityPolicy });
  const landAdmissionOf = (state: string, target: string) => reviewAdmission({
    pr, head: target, title: 'Review cap', labels: [], files: target === head ? [file] : ['src/pr-feature.ts'],
    landHold: null, pregateSecurity: null, postLand: false, repairPush: () => false, now: Date.parse(policy.absenceDelegation!.expiresAt),
    reviews: createReviewIndex(state, () => true)(pr), waivers: [],
    carries: (kind, from) => identity.carries(kind, from, target),
  }, policy);
  const merge = landAdmissionOf(closed, cleanMergeOnly);
  const wait = landAdmissionOf(closed, head);
  const failed = landAdmissionOf(open, cleanMergeOnly);
  const openWait = landAdmissionOf(open, head);
  const before = { delegated: !failed.admit && failed.cls === 'review-fail',
    merge: merge.admit && merge.via === 'carried' && !capped(closed, cleanMergeOnly),
    open: !openWait.admit && openWait.cls === 'review-required' && !capped(open, head),
    delta: !wait.admit && wait.cls === 'review-required' && wait.why.includes('PR-own diff') && !capped(closed, head) };
  const run = await runPrOwnReview(closed, repo, pr, head, { save: 'pr' });
  const release = (run.results[0]?.reviewCapPolicy as { releasePath?: string } | undefined)?.releasePath;
  const after = landAdmissionOf(closed, head);
  return { ...before, reviewed: release === 'post-pass-delta' && run.reviewerDiffs.length === 1 && run.reviewerDiffs[0]!.includes(file),
    refusal: run.results[0]?.refusal ?? null, admitted: after.admit && after.via === 'clear', spent: capped(closed, repo.mergeThenFix) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CAP-TRAIN-ADMISSION-MISMATCH', title: 'Carry merge PASS or review the new PR diff once at the cap',
  async run(ctx) {
    const result = await replayCap(ctx.universeRoot, ctx.seed);
    ctx.recorder.event('review-cap-train', result);
    return result.delegated && result.merge && result.open && result.delta && result.reviewed && result.admitted && result.spent && !result.refusal
      ? { ok: true } : simWorldFailure(`Expected carried PASS, open review and one delta, got ${JSON.stringify(result)}`);
  },
}];
