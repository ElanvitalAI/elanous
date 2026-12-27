// REVIEW-ROUNDS-PER-PR-METRIC — SimKit scene for board cell REVIEW-ROUNDS-PER-PR-METRIC (0.4.25 · #53108, #55629, #55594).
// Exercises the shipped entrypoints with synthetic events only under ctx.universeRoot (no product code changes, no external effects):
//   C1: triageRound (graphs/policies/review-inter-round.yaml from_round: 1) classifies core/edge from round 1;
//       edge-only heads close through proof scene or rejection via runSelfReviewCliCommand without re-review.
//   E1: reviewRoundCount pins +1 round for a new head containing core repairs (delta-only) and 0 for same-own-diff heads.
//   U1: 12-10 / 12-12 5–8 round PR fixtures (review-rounds-45073-1210.json & round-cap-1209.json) replay through readSavedRounds + triageRound.
//   C2: stage-ledger/review.jsonl per-PR review rounds (p50/p90/max) as REVIEW-LOOP KPI & same-tick prove/split/delegate prescription when > 3 rounds.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runSelfReviewCliCommand, reviewRoundCount } from '../../../agent-substrate/self-review-cli.js';
import { OPTS, REVIEW_FIXTURE_MODEL, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import type { ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { loadSelfBreachPolicy } from '../../../kit/elan-organ/self-breach-act.js';
import { loadInterRoundPolicy, readSavedRounds, triageOver3RoundPr, triageRound, type InterRoundInput } from '../../../kit/review-loop/inter-round.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, projectReviewLedger, readReviewRoundStats, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { runReviewLoopTick } from '../../../kit/stage-ledger/review-live.js';
import review45073Fixture from '../../../kit/review-loop/fixtures/review-rounds-45073-1210.json';
import { type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-12T04:00:00Z');
const MIN = 60_000;
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const head = (c: string, suffix = '') => `${suffix}${c.repeat(40)}`.slice(0, 40);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const verdictFail = (mustFix: string[]): ReviewResult => ({ verdict: 'fail', mustFix, shouldFix: [], reviewed: true });

export async function reviewRound(root: string, pr: number, h: string, review: ReviewResult, comments: string[]) {
  const prev = process.env.ELANOUS_STATE_DIR;
  const previousOverride = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root);
  try {
    const hn = harness({ reviews: [review] });
    const gh = hn.deps.gh;
    hn.deps.gh = (args, timeout) => {
      if (args[0] === 'pr' && args[1] === 'comment') {
        comments.push(String(args[args.indexOf('--body') + 1] ?? ''));
        return { status: 0, stdout: '', stderr: '' };
      }
      const res = gh(args, timeout);
      if (args[0] === 'pr' && args[1] === 'view' && res.status === 0) {
        return { ...res, stdout: JSON.stringify({ ...JSON.parse(res.stdout || '{}'), ...(res.stdout.includes('headRefOid') ? { headRefOid: h } : {}) }) };
      }
      return res;
    };
    await runSelfReviewCliCommand([String(pr)], { ...OPTS, model: REVIEW_FIXTURE_MODEL, full: true, noContextPack: true }, hn.deps);
    const saved = (() => {
      try { return JSON.parse(readFileSync(join(root, 'review-results', `pr-${pr}-${h.slice(0, 12)}.json`), 'utf8')) as Record<string, unknown>; }
      catch { return null; }
    })();
    return { saved, errors: hn.errs.join('\n') };
  } finally {
    if (previousOverride === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previousOverride, previousSource);
    if (prev === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prev;
  }
}

async function runChecks(root: string, ctx: Parameters<SimWorldScenario['run']>[0]): Promise<SimWorldScenarioOutcome> {
  mkdirSync(join(root, 'review-results'), { recursive: true });
  const now = new Date(T0);

  // C1: review-inter-round classifies core/edge from round 1 (from_round: 1); edge-only heads close through proof or rejection without re-review.
  const policy = loadInterRoundPolicy();
  if (policy.fromRound !== 1) {
    return fail('c1-from-round-1-missing', `expected review-inter-round.yaml from_round=1, got ${policy.fromRound}`);
  }
  const r1Mixed = triageRound({
    pr: 53108,
    rounds: [{ head: head('a'), reviewer: 'terra', verdict: 'fail', mustFix: ['parser returns the wrong value', 'retry after timeout opens two panes'] }],
  }, policy, now);
  if (!r1Mixed || JSON.stringify(r1Mixed.findings.map(f => f.class)) !== JSON.stringify(['core', 'edge'])) {
    return fail('c1-from-round-1-missing', `round-1 core/edge triage failed: ${JSON.stringify(r1Mixed)}`);
  }
  const r1EdgeOnly = triageRound({
    pr: 53109,
    rounds: [{ head: head('b'), reviewer: 'terra', verdict: 'fail', mustFix: ['retry after timeout opens two panes'] }],
  }, policy, now);
  if (!r1EdgeOnly || r1EdgeOnly.verdict !== 'split') {
    return fail('c1-edge-only-triage-failed', `expected verdict=split for edge-only r1, got ${JSON.stringify(r1EdgeOnly?.verdict ?? null)}`);
  }
  const comments: string[] = [];
  const edgeDoor = await reviewRound(root, 53110, head('c'), verdictFail([
    '장면을 추가해 재시작 경로를 확인해야 한다',
    'README 문구가 바뀐 동작을 설명하지 않는다',
  ]), comments);
  const r1Eval = edgeDoor.saved?.r1Eval as { core?: unknown[]; edges?: Array<{ disposition: string }> } | undefined;
  if (!edgeDoor.saved || edgeDoor.saved.verdict !== 'warn' || (edgeDoor.saved.mustFix as unknown[])?.length !== 0
    || !r1Eval || (r1Eval.core?.length ?? -1) !== 0
    || JSON.stringify(r1Eval.edges?.map(e => e.disposition)) !== JSON.stringify(['scene', 'reject'])
    || comments.length !== 1) {
    return fail('c1-edge-only-door-did-not-close', `edge-only r1 door did not close via proof/reject: ${JSON.stringify(edgeDoor.saved)}; errors: ${edgeDoor.errors}`);
  }
  ctx.recorder.event('c1.verified', { fromRound: policy.fromRound, r1MixedVerdict: r1Mixed.verdict, edgeDoorVerdict: edgeDoor.saved.verdict });

  // E1: new head with core repairs on the same PR pins exactly +1 round (delta-only); same own-diff head adds 0 rounds.
  const h1 = head('d', '1');
  const h2 = head('d', '2');
  const h3 = head('d', '3');
  const hMerge = head('d', 'm');
  const sameByDiff: NonNullable<Parameters<typeof reviewRoundCount>[3]> = (a, b) => {
    if (a === b) return { same: true, via: 'same-head', patchId: '' };
    if ((a === h2 && b === hMerge) || (a === hMerge && b === h2)) {
      return { same: true, via: 'patch-id', patchId: 'simulated-own-diff' };
    }
    return { same: false, unmeasured: false, reason: 'core-repair-delta' };
  };
  const cBefore = reviewRoundCount([h1], 0, h2, sameByDiff);
  const cAfterRepair = reviewRoundCount([h1, h2], 0, h3, sameByDiff);
  const cAfterMerge = reviewRoundCount([h1, h2], 0, hMerge, sameByDiff);
  if (cBefore.rounds !== 1 || cBefore.onReviewed !== false
    || cAfterRepair.rounds !== 2 || cAfterRepair.onReviewed !== false
    || cAfterMerge.rounds !== 2 || cAfterMerge.onReviewed !== true) {
    return fail('e1-delta-round-count-mismatch', JSON.stringify({ cBefore, cAfterRepair, cAfterMerge }));
  }
  ctx.recorder.event('e1.verified', { before: cBefore.rounds, afterRepair: cAfterRepair.rounds, afterMerge: cAfterMerge.rounds });

  // U1: replay 12-12 / 5–8 round PRs through readSavedRounds + triageRound.
  const u1Root = join(root, 'u1-replay');
  mkdirSync(join(u1Root, 'review-results'), { recursive: true });
  const r45073 = review45073Fixture as { pr: number; rounds: Array<{ head: string; verdict: string; mustFix: string[] }> };
  r45073.rounds.forEach((r, idx) => {
    writeFileSync(join(u1Root, 'review-results', `pr-${r45073.pr}-${r.head.slice(0, 12)}.json`), JSON.stringify({
      pr: String(r45073.pr), reviewed: true, headCommit: r.head, verdict: r.verdict, mustFix: r.mustFix,
      respondedModel: 'terra', at: new Date(T0 - (r45073.rounds.length - idx) * 20 * MIN).toISOString(),
    }));
  });
  const saved45073 = readSavedRounds(r45073.pr, u1Root);
  const triage45073 = triageRound({ pr: r45073.pr, ...saved45073 }, policy, now);
  const synthetic5to8: Array<{ pr: number; rounds: number }> = [
    { pr: 45501, rounds: 5 },
    { pr: 45502, rounds: 6 },
    { pr: 45503, rounds: 8 },
  ];
  let replayedCount = 0;
  for (const item of synthetic5to8) {
    for (let idx = 0; idx < item.rounds; idx += 1) {
      const h = head('f', `${item.pr}${idx}`);
      writeFileSync(join(u1Root, 'review-results', `pr-${item.pr}-${h.slice(0, 12)}.json`), JSON.stringify({
        pr: String(item.pr), reviewed: true, headCommit: h, verdict: idx === item.rounds - 1 ? 'warn' : 'fail',
        mustFix: idx === item.rounds - 1 ? [] : [`\`handler.ts\` round ${idx + 1} core defect persists`],
        respondedModel: 'terra', at: new Date(T0 - (item.rounds - idx) * 20 * MIN).toISOString(),
      }));
    }
    const saved = readSavedRounds(item.pr, u1Root);
    const t = triageRound({ pr: item.pr, ...saved }, policy, now);
    if (saved.rounds.length !== item.rounds || !t) {
      return fail('u1-replay-5-to-8-failed', `PR ${item.pr}: rounds=${saved.rounds.length}, expected=${item.rounds}, triage=${Boolean(t)}`);
    }
    replayedCount += 1;
  }
  if (saved45073.rounds.length < 5 || saved45073.rounds.length > 8 || !triage45073 || replayedCount !== 3) {
    return fail('u1-replay-5-to-8-failed', `45073 rounds=${saved45073.rounds.length}, replayedCount=${replayedCount}`);
  }
  ctx.recorder.event('u1.verified', { pr45073Rounds: saved45073.rounds.length, replayed5to8Prs: replayedCount });

  // C2: per-PR review rounds (p50, p90, max) measured from stage-ledger/review.jsonl as REVIEW-LOOP KPI + same-tick prove/split/delegate when > 3 rounds.
  const store = fileReviewLedgerStore(join(root, 'kpi-ledger'));
  const stagePolicy = loadReviewStagePolicy().policy;
  if (!stagePolicy) return fail('c2-stage-policy-missing', 'loadReviewStagePolicy() returned null');
  const io = { store, policy: stagePolicy };
  const prCounts: Array<[number, number]> = [[9001, 1], [9002, 2], [9003, 4], [9004, 6]];
  for (const [prNum, rounds] of prCounts) {
    for (let r = 1; r <= rounds; r += 1) {
      const rh = head('e', `${prNum}${r}`);
      const at = new Date(T0 + (prNum - 9000) * 10 * MIN + r * MIN);
      requestReview(io, { pr: prNum, head: rh, actor: 'REVIEW-LOOP', via: 'review-loop' }, at);
      recordReviewResult(io, {
        pr: prNum, head: rh, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra',
        reviewed: true, verdict: r === rounds ? 'pass' : 'fail', must: r === rounds ? [] : ['core defect'],
      }, new Date(at.getTime() + 10_000));
    }
  }
  const ledgerRead = store.read();
  if (!ledgerRead.ok) return fail('c2-ledger-read-failed', ledgerRead.error ?? 'read failed');
  const proj = projectReviewLedger(ledgerRead.rows);
  const roundStats = readReviewRoundStats(proj);
  const selfBreachPolicy = loadSelfBreachPolicy(join(REPO_ROOT, 'graphs/policies/self-breach-levers.yaml'));
  const reviewLoopRoundsKpi = selfBreachPolicy.actors['REVIEW-LOOP']?.roundsKpi ?? null;
  if (roundStats.prs !== 4 || roundStats.p50 !== 2 || roundStats.p90 !== 6 || roundStats.max !== 6
    || JSON.stringify(roundStats.over3Prs) !== JSON.stringify([9003, 9004])
    || reviewLoopRoundsKpi !== 'review_rounds_per_pr_p50') {
    return fail(
      'c2-kpi-and-over-3-rounds-unmet',
      `ledger round stats or REVIEW-LOOP rounds_kpi mismatch: stats=${JSON.stringify(roundStats)}, roundsKpi=${reviewLoopRoundsKpi}`,
    );
  }
  const over3Verdicts: Array<{ pr: number; verdict: string }> = [];
  for (const prNum of roundStats.over3Prs) {
    const rounds = proj.list
      .filter(e => e.pr === prNum && e.reviewed)
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .map(e => ({ head: e.head, reviewer: e.reviewer ?? 'terra', verdict: e.verdict ?? 'fail', mustFix: [...e.must] }));
    const t = triageOver3RoundPr({ pr: prNum, rounds }, policy, now);
    if (!t || !['prove', 'split', 'delegate'].includes(t.verdict)
      || !t.prescription.actor || !t.prescription.door || Date.parse(t.prescription.due) <= now.getTime()) {
      return fail('c2-over-3-rounds-prescription-missing', `PR ${prNum} >3 rounds did not produce prove/split/delegate in same tick: ${JSON.stringify(t)}`);
    }
    over3Verdicts.push({ pr: prNum, verdict: t.verdict });
  }
  const recordedTick = runReviewLoopTick(join(root, 'kpi-ledger'), now, { tickId: 'existing-review-rounds-scene' });
  const afterTick = store.read();
  if (!recordedTick.ok || !afterTick.ok) return fail('c2-live-tick-unavailable', 'review loop tick or ledger read failed');
  const recordedPrs = afterTick.rows.filter(r => r.meta?.roundDecisionTick === 'existing-review-rounds-scene')
    .map(r => r.meta?.pr).sort();
  if (JSON.stringify(recordedPrs) !== JSON.stringify([9003, 9004])) {
    return fail('c2-decision-rows-missing', JSON.stringify(recordedPrs));
  }
  ctx.recorder.event('c2.verified', { roundStats, reviewLoopRoundsKpi, over3Verdicts });

  ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 1 });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-ROUNDS-PER-PR-METRIC',
    title: 'REVIEW-ROUNDS-PER-PR-METRIC — round-1 core/edge triage, ledger p50/p90/max KPI, delta +1 round, 12-12 5-8 round replay',
    async run(ctx) {
      mkdirSync(ctx.universeRoot, { recursive: true });
      const workRoot = mkdtempSync(join(ctx.universeRoot, 'run-'));
      try {
        return await runChecks(workRoot, ctx);
      } finally {
        rmSync(workRoot, { recursive: true, force: true });
      }
    },
  },
];
