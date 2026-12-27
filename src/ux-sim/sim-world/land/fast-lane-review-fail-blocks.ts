import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { createReviewIndex, loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { REVIEW_FAIL_AFTER_BOARDING } from '../../../land-graph/train/body.js';
import { FAST_CHECKS } from '../../../land-graph/train/fast-lane.js';
import { boardingEnvelope, livePorts, loadLandTrainPolicyFile, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAST-LANE-REVIEW-FAIL-BLOCKS',
  title: 'A fast-lane car with a core review failure cannot board',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    const stateRoot = join(root, 'state');
    const config = join(root, 'config');
    const reviewDir = join(config, 'review-results');
    const receiptDir = join(stateRoot, 'land-graph', 'train-receipts');
    mkdirSync(repo, { recursive: true });
    mkdirSync(reviewDir, { recursive: true });
    mkdirSync(receiptDir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('commit', '-qm', 'main', '--allow-empty');
    const mainSha = git('rev-parse', 'HEAD');
    git('checkout', '--detach', '-q');
    git('branch', '-f', 'main', mainSha);
    git('update-ref', 'refs/remotes/origin/main', mainSha);
    git('remote', 'add', 'origin', repo);
    mkdirSync(join(repo, 'docs'), { recursive: true });
    writeFileSync(join(repo, 'docs/change.md'), 'change\n');
    git('add', 'docs/change.md');
    git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD');
    const pr: PrInfo = { number: 45922, head, base: 'main', draft: false, state: 'OPEN', title: 'Sim', author: 'sim', files: ['docs/change.md'] };
    const landScript = join(root, 'fake-land-direct.sh');
    const paths: LivePaths = {
      stateRoot, seatState: stateRoot, repo, tools: root, landDirect: ['sh', landScript],
      ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'),
      predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md'),
    };
    const policy = loadReviewHoldPolicy();
    const now = Date.parse('2026-12-14T22:57:00Z');
    const deps = {
      stateRoot, now: () => new Date(now),
      receipt: () => ({ dir: join(root, 'green') }),
      reviewHold: (p: PrInfo) => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        pregateSecurity: { status: 'PASS', candidates: 0 }, postLand: true, now,
        reviews: createReviewIndex(config, () => true)(p.number), waivers: readReviewWaivers(stateRoot, policy, p.number),
        carries: () => ({ same: false, unmeasured: false, reason: 'sim: same head' }) }, policy),
    } as unknown as LandDeps;
    const reviewFile = join(reviewDir, `pr-45922-${head.slice(0, 12)}.json`);
    const writeCoreFail = () => writeFileSync(reviewFile, JSON.stringify({
      pr: '45922', model: 'sim-reviewer', verdict: 'fail', findings: [{ text: 'A core check is missing.', class: 'core' }],
      securityFindings: [], mustFix: ['A core check is missing.'], shouldFix: [], reviewed: true, invalid: false,
      headCommit: head, at: '2026-12-14T22:42:42.135Z',
    }));
    const before = boardingEnvelope(deps, paths, pr);
    writeCoreFail();
    const after = boardingEnvelope(deps, paths, pr, undefined, before);
    const observed = { before: before.lane, after: after.lane, reviewFail: 'reviewFail' in after && after.reviewFail === true };
    ctx.recorder.event('fast-lane.review-fail', observed);
    if (observed.before !== 'board' || observed.after !== 'held' || !observed.reviewFail)
      return simWorldFailure('fast lane review admission differs', JSON.stringify(observed));

    // Shipped live.ts merge-door checks for a fast-lane PR without security changes (even when bypassing review).
    const trainPolicy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const live = livePorts(trainPolicy, paths, () => {}, deps);
    const car = { pr: pr.number, head, files: pr.files, changedLines: 1, priorRefusals: 0, receipt: '45922-sim', boarding: before };
    const receipt = { main: mainSha, commit: head, prs: { [pr.number]: head }, checks: FAST_CHECKS };

    const runMergeDoor = async (tag: string, beforeLand?: () => boolean) => {
      const ranMarker = join(root, `land-ran-${tag}`);
      const events: Record<string, unknown>[] = [];
      writeFileSync(landScript, `#!/bin/sh\ntouch '${ranMarker}'\necho 'OK batch-preflight'\n`);
      try {
        const res = await live.land.call({ ...live, ledger: (e: Record<string, unknown>) => { events.push(e); } },
          car, receipt, undefined, beforeLand);
        return {
          landed: res.landed,
          held: res.held === true,
          ran: existsSync(ranMarker),
          atMergeRow: events.some(e => e.event === 'train.review-fail-at-merge' && e.pr === pr.number),
          detailHasReviewFail: res.detail.includes(REVIEW_FAIL_AFTER_BOARDING),
        };
      } finally {
        rmSync(ranMarker, { force: true });
      }
    };

    // 1. Same-head core FAIL already exists before entering the merge door.
    const alreadyFail = await runMergeDoor('already-present');
    ctx.recorder.event('fast-lane.merge-door-already-fail', alreadyFail);
    if (alreadyFail.landed || !alreadyFail.held || alreadyFail.ran || !alreadyFail.atMergeRow || !alreadyFail.detailHasReviewFail)
      return simWorldFailure('fast lane merge door ran or did not hold on already-present core fail', JSON.stringify(alreadyFail));

    // 2. Clean fast-lane car acquires merge lock, then same-head core FAIL arises immediately after lock acquisition.
    let lockChecks = 0;
    try {
      rmSync(reviewFile, { force: true });
      const lockFail = await runMergeDoor('after-lock', () => {
        if (++lockChecks === 2) writeCoreFail(); // call 1 = pre-lock early check, call 2 = inside merge lock
        return true;
      });
      ctx.recorder.event('fast-lane.merge-door-lock-fail', lockFail);
      if (lockFail.landed || !lockFail.held || lockFail.ran || !lockFail.atMergeRow || !lockFail.detailHasReviewFail)
        return simWorldFailure('fast lane merge door ran or did not hold on lock-acquired core fail', JSON.stringify(lockFail));
    } finally {
      rmSync(reviewFile, { force: true });
    }
    return { ok: true };
  },
}];
