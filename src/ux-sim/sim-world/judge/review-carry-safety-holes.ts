import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newerFailOfIdentity } from '../../../agent-substrate/self-review-cli.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import {
  buildPrOwnDiffRepo, carriedFailRowOf, diffHeaderFiles, identityPickOf, landAdmissionOf,
  mainFileFailRow, passRowOf, runPrOwnReview, savedPrOwnRow, securityFailRow, seedPrOwnState,
} from '../supervisors/REVIEW-DELTA-PR-OWN-DIFF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CARRY-SAFETY-HOLES',
  title: 'Review carry preserves valid failures and refuses unmeasured saves',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = buildPrOwnDiffRepo(root, ctx.seed);
    const { mergeOnly: old, mergeOnly2: head, oldHead } = repo;
    const pr = 46280;
    const fail = (reason: string, evidence: unknown) => simWorldFailure(JSON.stringify(evidence) ?? "missing evidence", reason);
    const valid = seedPrOwnState(root, repo, pr, 'valid', [
      securityFailRow(pr, old, 1), carriedFailRowOf(pr, head, old, true),
    ]);
    // The fake reviewer returns PASS without assessing the prior must.
    const full = await runPrOwnReview(valid, repo, pr, head, { full: true });
    const row = full.results[0];
    if (row?.basedOn !== head || row.deltaRefusal !== 'delta-assessment-invalid'
      || !full.reviewerIntents[0]?.includes('pr-feature.ts') || full.events.some(e => e.event === 'review.full-fresh')) {
      return fail('C1: full review lost the carried finding', row);
    }

    const reshop = seedPrOwnState(root, repo, pr, 'reshop', [
      securityFailRow(pr, old, 1), passRowOf(pr, old, 600_000),
    ]);
    const pick = identityPickOf(reshop, repo, pr, head);
    const carry = await runPrOwnReview(reshop, repo, pr, head, { sinceReview: old.slice(0, 12) });
    if (pick?.kind !== 'review-fail' || pick.fromHead !== old || pick.verdict !== 'fail'
      || carry.results[0]?.refusal !== 'newer-fail' || carry.results[0].standingFailHead !== old) {
      return fail('C2: same-head PASS escaped to a merge head', { pick, result: carry.results[0] });
    }

    const missing = seedPrOwnState(root, repo, pr, 'missing', [securityFailRow(pr, 'f'.repeat(40), 1)]);
    const unknown = await runPrOwnReview(missing, repo, pr, head, { sinceReview: oldHead.slice(0, 12), save: 'pr' });
    const git = gitAt(repo.dir);
    let patchFailed = false;
    const standing = newerFailOfIdentity(String(pr), head, {
      headCommit: oldHead, file: `pr-46280-${oldHead.slice(0, 12)}.json`, result: savedPrOwnRow(reshop, pr, oldHead)!,
    }, { reviewGitRun(args, opts) {
      if (args[0] !== 'patch-id') return git(args, opts);
      patchFailed = true;
      return { status: 1, stdout: '', stderr: 'simulated patch-id failure' };
    } }, reshop);
    if (!patchFailed || standing.status !== 'unmeasured'
      || !unknown.events.some(e => e.event === 'review.carried-not-saved' && e.data.reason === 'identity-unmeasured')) {
      return fail('C3: unmeasured identity treated as clear', { patchFailed, standing, events: unknown.events });
    }

    const admission = landAdmissionOf(reshop, repo, pr, head);
    const outcomes = [savedPrOwnRow(valid, pr, head)?.verdict, landAdmissionOf(valid, repo, pr, head).admit,
      savedPrOwnRow(reshop, pr, head), admission.admit ? "admitted" : admission.cls, savedPrOwnRow(missing, pr, head)];
    ctx.recorder.event('review-carry.ledgers', { outcomes, standing });
    if (JSON.stringify(outcomes) !== '["fail",false,null,"review-fail",null]') return fail('U1: unsafe ledger outcome', outcomes);

    // Add 22 files to the fixture's three PR changes to reproduce the 495 vs 25 scope boundary.
    for (let i = 0; i < 22; i++) writeFileSync(join(repo.dir, 'src', `own-${i}.ts`), 'export {};\n');
    if (git(['add', 'src']).status !== 0 || git(['commit', '-qm', 'Additional PR files']).status !== 0) {
      return fail('E1: fixture commit failed', repo.dir);
    }
    const wide = git(['rev-parse', 'HEAD']).stdout.trim();
    // A merge-only successor has consumed no model call of its own.
    if (git(['checkout', '-q', 'main']).status !== 0
      || git(['commit', '--allow-empty', '-qm', 'Advance main']).status !== 0
      || git(['push', '-q', 'origin', 'main']).status !== 0
      || git(['checkout', '-q', '--detach', wide]).status !== 0
      || git(['merge', '-q', '--no-ff', '--no-edit', 'main']).status !== 0) {
      return fail('E1: fixture merge failed', wide);
    }
    const merged = git(['rev-parse', 'HEAD']).stdout.trim();
    const contaminated = seedPrOwnState(root, repo, pr, 'wide', [
      mainFileFailRow(pr, wide), carriedFailRowOf(pr, merged, wide),
    ]);
    const fresh = await runPrOwnReview(contaminated, repo, pr, merged, { full: true });
    const again = await runPrOwnReview(contaminated, repo, pr, merged, { full: true });
    if (!fresh.events.some(e => e.event === 'review.full-fresh') || fresh.reviewerDiffs.length !== 1
      || diffHeaderFiles(fresh.reviewerDiffs[0]!).length !== 25 || savedPrOwnRow(contaminated, pr, merged)?.verdict !== 'pass'
      || again.reviewerDiffs.length !== 0 || again.results[0]?.capRefusalReason !== 'same-head-spent') {
      return fail('E1: contaminated review did not receive exactly one fresh review', [fresh.results[0], again.results[0]]);
    }
    const changed = seedPrOwnState(root, repo, pr, 'changed');
    const next = await runPrOwnReview(changed, repo, pr, repo.mergeThenFix, { sinceReview: oldHead.slice(0, 12) });
    if (next.reviewerDiffs.length !== 1 || !next.reviewerDiffs[0]?.includes('pr-v2-fix-')
      || JSON.stringify(diffHeaderFiles(next.reviewerDiffs[0])) !== '["src/pr-feature.ts"]') {
      return fail('E1: new PR commit did not get a new review', next.results[0]);
    }
    return { ok: true };
  },
}];
