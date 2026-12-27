// #45445 / #45468 — one reviewer sees three incomplete assessments before the next review-loop tick.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parseReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { assessDeltaReview } from '../../../agent-substrate/self-review-cli.js';
import { decideReviewer, loadReviewMixPolicy, reviewersOf } from '../../../kit/review-mix/index.js';
import { liveReviewFailureBlocks } from '../../../kit/review-mix/live.js';
import { recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { detectRunaway, type TraceRow } from '../../elan-sim/detectors.js';
import { loadElanSimPolicy } from '../../elan-sim/policy.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const pr = 45483; // Source: the review ledger incident reproduced in review-delta-fail-blames-reviewer.sim.test.ts
const head = 'b'.repeat(40);
const minute = 60_000;

async function replay(ctx: SimWorldScenarioContext, name: string, prs: number[], failFirst: boolean) {
  const stateRoot = join(ctx.universeRoot, name);
  const io = liveReviewIo(stateRoot)!;
  const policy = loadReviewMixPolicy();
  const reviewer = reviewersOf(policy)[0]! ?? reviewersOf(loadReviewMixPolicy())[0]!; // #51583: reviewer order comes from the policy.
  const land: Record<string, unknown>[] = [];
  let now = Date.parse('2026-12-11T20:46:55Z');
  for (const number of prs) {
    const at = new Date(now);
    const assessment = assessDeltaReview(parseReviewResult('VERDICT: PASS\nREQUIREMENTS:\n- DELTA-FINDING 1: FIXED'), {
      file: 'baseline', headCommit: 'a'.repeat(40), reviewInputChars: 100, reviewDurationMs: 100, result: {},
      mustFix: ['Missing validation', 'Dropped update'], security: [false, false],
    });
    assert(!assessment.valid);
    assert.equal(assessment.reason, 'delta-assessment-incomplete');
    const target = { pr: number, head, actor: 'REVIEW-LOOP', via: 'review-loop' } as const;
    assert(requestReview(io, target, at).ok);
    assert(recordReviewResult(io, { ...target, reviewer, reviewed: false, verdict: null,
      failed: true, failureReason: assessment.reason }, at).ok);
    land.push({ pr: number, head, at: at.toISOString(), event: 'decision', cls: 'review-required' });
    now += minute;
  }
  const rows = io.store.read();
  assert(rows.ok);
  const incomplete = rows.rows.filter(r => r.phase === 'result' && r.meta?.failureReason === 'delta-assessment-incomplete').length;
  // Negative control: prove this ledger would trip the actual streak threshold without the exclusion.
  assert.deepEqual(Object.keys(liveReviewFailureBlocks(stateRoot, { ...policy, nonReviewerReasons: undefined }, now)), [reviewer]);
  const blocks = liveReviewFailureBlocks(stateRoot, policy, now);
  const card = loadCard('review-loop');
  const env = { stateRoot, card };
  const trace: TraceRow[] = [];
  let reads = 0;
  const { authorFamilies } = liveReviewLoopDeps(env, {
    resolveRepo: () => ({ root: stateRoot, slug: null }),
    // #50462 retries a failed GraphQL read through REST; fail both doors on the first lookup.
    runGh: () => ++reads <= 2 && failFirst ? { ok: false, stdout: '' }
      : { ok: true, stdout: JSON.stringify({ headRefName: 'feature', commits: [] }) },
  });
  const body = createReviewLoopBody(env, {
    nowMs: () => now, landRows: () => land, landQueueP0: () => new Set(), authorFamilies,
    decide: number => decideReviewer({ pr: number, policy, signals: {
      failing: blocks, codexLevel: 'L0', grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null,
      claude: { account: 'default', home: null, looked: [], unmeasured: false },
    } }),
    freeSlots: () => 4 - trace.length, result: () => null, alive: () => true, logTail: () => '',
    start(number, sha, chosen) {
      trace.push({ t: now, from: card.address, to: chosen, verb: 'review', subject: number + '@' + sha });
      return { ok: true, token: String(number), pid: number };
    },
    release: () => {}, heartbeat: () => {}, stop: () => false, writeTriage: () => false, post: () => null,
  });
  const tick = () => withPolicies(card.policies, async () => {
    const clock = { now: new Date(now), card } as BodyCtx;
    const obs = await body.observe(clock);
    for (const step of body.plan(obs, clock)) {
      await body.actions[step.action]!.run(step.target, { ...clock, obs, by: card.address });
    }
    now += minute;
  });
  if (failFirst) {
    await tick();
    assert.equal(reads, 2);
    assert.equal(trace.length, 0);
    await tick(); // A failed author lookup yields the next tick, then expires after ten minutes.
    now += 10 * minute;
  }
  await tick();
  await tick(); // The same landing requests remain visible while the jobs are running.
  const runaway = detectRunaway(trace, [], loadElanSimPolicy().detectors.runaway);
  ctx.recorder.event('review.delta-chain', { name, incomplete, blocks, reads, trace, runaway });
  if (name === 'same-head') {
    const metrics = { incomplete, reviewBlocks: Object.keys(blocks).length, reReviews: trace.length, runaway: runaway.length };
    for (const [metric, value] of Object.entries(metrics)) {
      ctx.recorder.event('simkit.metric', { name: metric, value, unit: 'count' });
    }
    assert.equal(trace.length, 1);
  }
  assert.equal(incomplete, 3);
  assert.equal(Object.keys(blocks).length, 0);
  assert.equal(runaway.length, 0);
  if (failFirst) assert.equal(reads, 3);
  return trace.map(r => r.subject).sort();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-SCENE-REVIEW-DELTA-CHAIN',
  title: 'Incomplete delta reviews do not block reviewers or trigger runaway alerts',
  async run(ctx) {
    assert.deepEqual(await replay(ctx, 'same-head', [pr, pr, pr], true), [pr + '@' + head]);
    // Distinct PRs must still get their own reviews even if they point at the same commit.
    assert.deepEqual(await replay(ctx, 'distinct', [pr, pr + 1, pr + 2], false),
      [pr + '@' + head, (pr + 1) + '@' + head, (pr + 2) + '@' + head]);
    return { ok: true };
  },
}];
