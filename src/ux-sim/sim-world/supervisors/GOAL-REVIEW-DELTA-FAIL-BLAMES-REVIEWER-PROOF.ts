// SIM-WORLD supervisors · REVIEW-DELTA-FAIL-BLAMES-REVIEWER (0.4.12 P0):
// Proves that 3 consecutive delta-assessment-incomplete/invalid failures on one PR never blame the reviewer
// (reviewer block = 0, other PRs keep the reviewer, only that PR is held), while genuine reviewer failures still block.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { countsReviewRetry, emptyReviewLoopState, pickReviewer, planReviewTick, runKey } from '../../../kit/review-loop/index.js';
import { decideReviewer, loadReviewMixPolicy, type ReviewSignals, type Reviewer } from '../../../kit/review-mix/index.js';
import { liveReviewDecision, liveReviewFailureBlocks } from '../../../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const HEAD = 'b'.repeat(40);
const OTHER_HEAD = 'c'.repeat(40);
const START = Date.parse('2026-12-11T15:00:00.000Z');
const ONE_MIN = 60_000;
const OK_SIGNALS: ReviewSignals = {
  codexLevel: 'L0',
  grokUsable: true, weeklyUsableAt: () => true,
  geminiBlocked: null,
  claude: { account: 'default', home: '/tmp/claude-default', looked: [], unmeasured: false },
};

function recordThreeFailures(root: string, pr: number, reviewer: Reviewer, failureReason: string, baseTime = START): void {
  const store = fileReviewLedgerStore(root);
  const io = { store, policy: loadReviewStagePolicy().policy! };
  for (let i = 0; i < 3; i++) {
    const at = new Date(baseTime + i * ONE_MIN);
    const req = requestReview(io, { pr, head: HEAD, actor: 'REVIEW-LOOP', via: 'review-loop' }, at);
    if (!req.ok) throw new Error(`requestReview failed: ${req.reason}`);
    const res = recordReviewResult(io, {
      pr,
      head: HEAD,
      actor: 'REVIEW-LOOP',
      via: 'review-loop',
      reviewer,
      reviewed: false,
      verdict: null,
      failed: true,
      failureReason,
    }, at);
    if (!res.ok) throw new Error(`recordReviewResult failed: ${res.reason}`);
  }
}

function readReviewLoopRetryMax(): number {
  const doc = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/loop-agents/review-loop/agent.yaml'), 'utf8')) as {
    policies?: { retry_max?: number };
  };
  return doc.policies?.retry_max ?? 1;
}

async function runProof(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const baseRoot = join(ctx.universeRoot, `review-delta-blame-${ctx.engine}-s${ctx.seed}`);
  const rootIncomplete = join(baseRoot, 'incomplete');
  const rootInvalid = join(baseRoot, 'invalid');
  const rootRealFail = join(baseRoot, 'real-fail');
  mkdirSync(rootIncomplete, { recursive: true });
  mkdirSync(rootInvalid, { recursive: true });
  mkdirSync(rootRealFail, { recursive: true });

  const policy = loadReviewMixPolicy();
  const prHeld = 45340;
  const prOther = 45341;

  // S1: 3 consecutive delta-assessment-incomplete failures on one PR across reviewers -> 0 reviewer blocks, only PR held.
  recordThreeFailures(rootIncomplete, prHeld, 'terra', 'failed: delta-assessment-incomplete', START);
  recordThreeFailures(rootIncomplete, prHeld, 'claude-acp', 'failed: delta-assessment-incomplete', START + 5 * ONE_MIN);
  recordThreeFailures(rootIncomplete, prHeld, 'gemini-acp', 'failed: delta-assessment-incomplete', START + 10 * ONE_MIN);

  const checkAt = START + 15 * ONE_MIN;
  const blocks = liveReviewFailureBlocks(rootIncomplete, policy, checkAt);
  if (Object.keys(blocks).length !== 0) {
    return fail('S1-reviewer-blocked-on-delta-incomplete', blocks);
  }

  const otherDecision = liveReviewDecision(prOther, {
    stateRoot: rootIncomplete,
    now: checkAt,
    policy,
    codexLevel: () => 'L0',
    grokUsable: () => true,
    geminiBlocked: () => null,
    loggedIn: () => true,
    probe: () => null,
  });
  if (!otherDecision.reviewer) {
    return fail('S1-other-pr-lost-reviewer', otherDecision);
  }

  if (!countsReviewRetry('delta-assessment-incomplete')) {
    return fail('S1-retry-not-counted', 'delta-assessment-incomplete');
  }
  const state = emptyReviewLoopState();
  const heldKey = runKey(prHeld, HEAD);
  state.retries[heldKey] = 3;
  state.retryFailedAt = { [heldKey]: new Date(START + 12 * ONE_MIN).toISOString() };
  const plan = planReviewTick({
    waits: [
      { pr: prHeld, head: HEAD, since: new Date(START).toISOString() },
      { pr: prOther, head: OTHER_HEAD, since: new Date(START + ONE_MIN).toISOString() },
    ],
    now: new Date(checkAt),
    state,
    runStates: new Map(),
    hasResult: () => false,
    free: 2,
    decide: (pr) => pickReviewer(decideReviewer({ pr, policy, signals: { ...OK_SIGNALS, failing: blocks } }), new Set()),
    policy: {
      overloadStreakMax: 2,
      overloadCoolMin: 15,
      noResultMin: 20,
      retryMax: readReviewLoopRetryMax(),
      retryExpireMin: 360,
      sameHeadRunMax: 3,
      reviewWaitingMax: 10,
      trainRequestMaxAgeMin: 60,
    },
  });
  if (plan.held.map((h) => h.pr).join(',') !== String(prHeld)) {
    return fail('S1-held-pr-mismatch', plan.held);
  }
  const dispatched = plan.steps.filter((s) => s.action === 'review');
  if (dispatched.map((s) => s.pr).join(',') !== String(prOther)) {
    return fail('S1-dispatched-pr-mismatch', dispatched);
  }

  // S2: 3 consecutive delta-assessment-invalid failures -> 0 reviewer blocks.
  recordThreeFailures(rootInvalid, prHeld, 'terra', 'failed: delta-assessment-invalid', START);
  const invalidBlocks = liveReviewFailureBlocks(rootInvalid, policy, START + 5 * ONE_MIN);
  if (Object.keys(invalidBlocks).length !== 0) {
    return fail('S2-reviewer-blocked-on-delta-invalid', invalidBlocks);
  }

  // S3: policy-driven exclusion + genuine reviewer failure still triggers failure_streak block.
  const withoutDelta = {
    ...policy,
    nonReviewerReasons: (policy.nonReviewerReasons ?? []).filter((r) => !r.startsWith('delta-assessment-')),
  };
  const mutatedBlocks = liveReviewFailureBlocks(rootIncomplete, withoutDelta, checkAt);
  if (!mutatedBlocks.terra || !mutatedBlocks.terra.includes('3 failed runs in a row')) {
    return fail('S3-policy-toggle-did-not-restore-block', mutatedBlocks);
  }

  recordThreeFailures(rootRealFail, 45342, 'gemini-acp', 'failed: reviewer process exit 1', START);
  const realBlocks = liveReviewFailureBlocks(rootRealFail, policy, START + 5 * ONE_MIN);
  if (!realBlocks['gemini-acp'] || !realBlocks['gemini-acp'].includes('3 failed runs in a row')) {
    return fail('S3-real-failure-not-blocked', realBlocks);
  }

  // S4: reason-only delta-assessment rows and mixed-case reasons never blame reviewers, while non-boundary collisions still block.
  const rootBoundary = join(baseRoot, 'boundary');
  mkdirSync(rootBoundary, { recursive: true });
  // Rows written before #45336 (REVIEW-NO-RUN-REASON-REQUIRED) carried only the top-level reason — the writer now refuses such a
  // row, so the legacy rows are laid down as they sit in the ledger.
  const boundaryLedger = stageLedgerPath(rootBoundary, 'review');
  mkdirSync(dirname(boundaryLedger), { recursive: true });
  for (let i = 0; i < 3; i++) {
    const at = new Date(START + i * ONE_MIN).toISOString();
    appendFileSync(boundaryLedger, JSON.stringify({ schema: 'stage-ledger/1', stage: 'review', id: `legacy-${i}`, phase: 'result', at, actor: 'REVIEW-LOOP',
      reason: 'failed=delta-assessment-incomplete', path: 'review-loop', subject: `${prHeld}@${HEAD}`, outcome: 'lost',
      meta: { state: 'result', via: 'review-loop', pr: prHeld, head: HEAD, reviewer: 'terra', reviewed: false, failed: true } }) + '\n');
  }
  recordThreeFailures(rootBoundary, 45343, 'claude-acp', 'failed: delta-assessment-incomplete-backend-crash', START + 5 * ONE_MIN);
  const boundaryBlocks = liveReviewFailureBlocks(rootBoundary, policy, START + 10 * ONE_MIN);
  if (boundaryBlocks.terra !== undefined) {
    return fail('S4-reason-only-delta-blamed-reviewer', boundaryBlocks);
  }
  if (!boundaryBlocks['claude-acp'] || !boundaryBlocks['claude-acp'].includes('3 failed runs in a row')) {
    return fail('S4-non-boundary-failure-falsely-exempted', boundaryBlocks);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-DELTA-FAIL-BLAMES-REVIEWER-PROOF',
  title: 'delta-assessment-incomplete/invalid 3x on one PR holds only that PR; 0 reviewer blocks; genuine reviewer failure still blocks',
  run: runProof,
}];
