// Exercise the review ledger entry and the shipped review-loop look in an isolated universe.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { setSystemTime } from 'bun:test';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { harness, OPTS, REVIEW_FIXTURE_MODEL } from '../../../agent-substrate/self-review-cli-repo-fixture.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { readReviewLoopState } from '../../../kit/review-loop/index.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { requestReview, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

// Run a 5–8 round 12-12 replay through the actual self-review entry and stage-ledger writer.
// Only the PR service and reviewer answer are synthetic; parsing and review decisions are real.
async function replayEntry(root: string, onlyRepair = false): Promise<SimWorldScenarioOutcome> {
  const before = process.env.ELANOUS_STATE_DIR;
  const previousConfig = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root, 'programmatic');
  try {
    const prs = onlyRepair ? [[45504, 8, 'parser returns the wrong value']] as const : [
      [45501, 5, 'parser returns the wrong value'],
      [45502, 8, 'retry after timeout opens two panes'],
      [45503, 6, 'old main already landed'],
      [45504, 7, 'parser returns the wrong value'],
    ] as const;
    for (const [pr, count, finding] of prs) {
      for (let round = onlyRepair ? count : 1; round <= count; round++) {
        const head = `${pr.toString(16)}${round.toString(16)}`.padEnd(40, 'a');
        const at = Date.parse('2026-12-12T04:00:00.000Z') + round * 60_000;
        setSystemTime(at);
        const h = harness();
        let clock = at;
        h.deps.now = () => (clock += 25);
        const gh = h.deps.gh;
        h.deps.gh = (args, timeout) => {
          const out = gh(args, timeout);
          if (args[0] === 'pr' && args[1] === 'view' && out.status === 0 && out.stdout.includes('headRefOid'))
            return { ...out, stdout: JSON.stringify({ ...JSON.parse(out.stdout), headRefOid: head }) };
          return out;
        };
        h.deps.reviewPullRequest = reviewPullRequest;
        h.deps.makeApiLlm = (model, options) => async () => {
          options?.onResolved?.('sim-reviewer', model);
          return [`VERDICT: ${onlyRepair ? 'PASS' : 'FAIL'}`, 'REQUIREMENT-CHECK:', '- goal: ok', '- split: ok', '- universe: ok', '- coreEdge: ok',
            'MUST-FIX:', round === 1 ? `- ${finding}` : '- (없음)', 'SHOULD-FIX: none',
            ...(round > 1 ? ['REQUIREMENTS:', onlyRepair ? '- DELTA-FINDING 1: FIXED' : `- DELTA-FINDING 1: OPEN | ${finding}`] : [])].join('\n');
        };
        const out = await runSelfReviewCliCommand([String(pr)], { ...OPTS, model: REVIEW_FIXTURE_MODEL, full: true, noContextPack: true, json: true }, h.deps);
        const result = out.results[0];
        const expectedVerdict = onlyRepair ? 'pass' : 'fail';
        if (out.failed !== 0 || result?.reviewed !== true || result.headCommit !== head || result.verdict !== expectedVerdict) {
          const detail = `expected PR ${pr} round ${round} reviewed ${expectedVerdict} at ${head}, observed ${JSON.stringify(out)} errors ${JSON.stringify(h.errs)}`;
          return simWorldFailure(detail, detail);
        }
      }
    }
    return { ok: true };
  } finally {
    setSystemTime();
    if (previousConfig) setElanousConfigDir(previousConfig, previousSource);
    else resetElanousConfigDir();
    if (before === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = before;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-ROUNDS-ARE-READ-BY-THE-LOOP',
  title: 'Review loop reads review rounds',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rounds');
    const now = new Date('2027-01-04T01:00:00.000Z');
    const io = liveReviewIo(root);
    if (!io) return simWorldFailure('ledger policy', 'expected review ledger policy, observed unavailable');
    for (const [pr, count] of [[9001, 1], [9002, 2], [9003, 5], [9004, 8], [9005, 6], [9006, 7]] as const) {
      for (let round = 1; round <= count; round++) {
        const head = `${pr.toString(16)}${round.toString(16)}`.padEnd(40, 'a');
        const at = new Date(now.getTime() + round * 1000);
        const request = requestReview(io, { pr, head, actor: 'sim', via: 'review-loop' }, at);
        if (!request.ok) return simWorldFailure('request', `expected request success, observed ${JSON.stringify(request)}`);
        const finding = pr === 9004 ? 'retry after timeout opens two panes' : pr === 9005 ? 'old main already landed' : 'parser returns the wrong value';
        const result = recordReviewResult(io, { pr, head, actor: 'sim', via: 'review-loop', reviewer: 'terra', reviewed: true, verdict: 'fail', must: [finding] }, at);
        if (!result.ok) return simWorldFailure('result', `expected result success, observed ${JSON.stringify(result)}`);
      }
    }
    // A new repaired head is pending review. It must not be condemned for older findings.
    const repairHead = '23274'.padEnd(40, 'b');
    const repair = requestReview(io, { pr: 9006, head: repairHead, actor: 'sim', via: 'review-loop' }, new Date(now.getTime() + 9000));
    if (!repair.ok) return simWorldFailure('repair request', `expected request success, observed ${JSON.stringify(repair)}`);
    const card = loadCard('review-loop');
    const env = { stateRoot: root, card };
    const live = liveReviewLoopDeps(env);
    const body = createReviewLoopBody(env, { ...live, landRows: () => [], freeSlots: () => 0, result: () => null,
      authorFamilies: () => [], judgeRequests: () => [], trainRequests: () => [], identityKey: () => null });
    const observation = await withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
    const kpi = readReviewLoopState(agentHome(root, 'review-loop')).kpi as Record<string, unknown> | undefined;
    const observed = [kpi?.review_rounds_per_pr_p50, kpi?.review_rounds_per_pr_p90, kpi?.review_rounds_per_pr_max];
    if (JSON.stringify(observed) !== JSON.stringify([5, 8, 8]))
      return simWorldFailure(`expected [5,8,8], observed ${JSON.stringify(observed)}`, `expected [5,8,8], observed ${JSON.stringify(observed)}`);
    const rulings = kpi?.review_round_rulings as Array<{ pr: number; verdict: string; head: string; prescription: { actor: string; door: string; due: string; verify: string }; findings: Array<{ text: string }> }> | undefined;
    const actualRows = rulings?.map(r => [r.pr, r.verdict, r.prescription.actor, r.prescription.due]);
    const expectedRows = [[9003, 'prove', 'AUTHOR', '2027-01-04T02:00:00.000Z'], [9004, 'split', 'BRD', '2027-01-04T01:30:00.000Z'], [9005, 'delegate', 'REVIEW-LOOP', '2027-01-04T01:15:00.000Z']];
    if (JSON.stringify(actualRows) !== JSON.stringify(expectedRows)) return simWorldFailure(`expected rulings ${JSON.stringify(expectedRows)}, observed ${JSON.stringify(actualRows)}`, `expected rulings ${JSON.stringify(expectedRows)}, observed ${JSON.stringify(actualRows)}`);
    const doors = rulings?.map(r => [r.prescription.door, r.prescription.verify]);
    const expectedDoors = [
      ['sim world run <world> --only <scene> on the PR head', 'the scene is GREEN on the head and the review ledger reads it (review-core-edge-proof)'],
      ['eln release checklist add <child> <title> --contract <file> — then a PR comment «scope → <child>»', 'child cell on the board ⊕ the PR lands core-only'],
      ['[review-over-strict] comment → review-waiver delegation tick', 'a DELEGATION review-waiver row for the head'],
    ];
    if (JSON.stringify(doors) !== JSON.stringify(expectedDoors)) return simWorldFailure(`expected prescription rows ${JSON.stringify(expectedDoors)}, observed ${JSON.stringify(doors)}`, `expected prescription rows ${JSON.stringify(expectedDoors)}, observed ${JSON.stringify(doors)}`);
    const subjects = observation.subjects.filter(s => s.kind === 'review-round-ruling').map(s => s.id);
    const expectedSubjects = ['9003@232b5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '9004@232c8aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '9005@232d6aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'];
    if (JSON.stringify(subjects) !== JSON.stringify(expectedSubjects)) return simWorldFailure(`expected look subjects ${JSON.stringify(expectedSubjects)}, observed ${JSON.stringify(subjects)}`, `expected look subjects ${JSON.stringify(expectedSubjects)}, observed ${JSON.stringify(subjects)}`);
    const ledger = io.store.read();
    if (!ledger.ok) return simWorldFailure('expected readable ledger', `expected readable ledger, observed ${ledger.error}`);
    const core = ledger.rows.filter(r => r.subject === `9003@${'232b5'.padEnd(40, 'a')}` && (r.meta as { reviewed?: boolean })?.reviewed === true);
    const must = (core.at(-1)?.meta as { must?: string[] } | undefined)?.must;
    if (JSON.stringify(must) !== JSON.stringify(['parser returns the wrong value'])) return simWorldFailure(`expected core finding retained, observed ${JSON.stringify(must)}`, `expected core finding retained, observed ${JSON.stringify(must)}`);
    await withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
    const repeated = readReviewLoopState(agentHome(root, 'review-loop')).kpi as Record<string, unknown> | undefined;
    const again = [repeated?.review_rounds_per_pr_p50, repeated?.review_rounds_per_pr_p90, repeated?.review_rounds_per_pr_max];
    if (JSON.stringify(again) !== JSON.stringify([5, 8, 8]))
      return simWorldFailure(`expected repeat [5,8,8], observed ${JSON.stringify(again)}`, `expected repeat [5,8,8], observed ${JSON.stringify(again)}`);
    const repeatRows = (repeated?.review_round_rulings as typeof rulings)?.map(r => [r.pr, r.verdict, r.prescription.actor, r.prescription.due]);
    if (JSON.stringify(repeatRows) !== JSON.stringify(expectedRows)) return simWorldFailure(`expected repeated rulings ${JSON.stringify(expectedRows)}, observed ${JSON.stringify(repeatRows)}`, `expected repeated rulings ${JSON.stringify(expectedRows)}, observed ${JSON.stringify(repeatRows)}`);
    const fixed = recordReviewResult(io, { pr: 9006, head: repairHead, actor: 'sim', via: 'review-loop', reviewer: 'terra', reviewed: true, verdict: 'pass', must: [] }, new Date(now.getTime() + 10000));
    if (!fixed.ok) return simWorldFailure('repair result', `expected repaired result success, observed ${JSON.stringify(fixed)}`);
    await withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
    const fixedKpi = readReviewLoopState(agentHome(root, 'review-loop')).kpi as Record<string, unknown> | undefined;
    const fixedPrs = (fixedKpi?.review_round_rulings as typeof rulings)?.map(r => r.pr);
    if (JSON.stringify(fixedPrs) !== JSON.stringify([9003, 9004, 9005])) return simWorldFailure(`expected no ruling for repaired head, observed PRs ${JSON.stringify(fixedPrs)}`, `expected PRs [9003,9004,9005], observed ${JSON.stringify(fixedPrs)}`);
    const path = join(root, 'stage-ledger', 'review.jsonl');
    const original = readFileSync(path, 'utf8');
    appendFileSync(path, '{broken\n');
    await withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
    const unreadable = readReviewLoopState(agentHome(root, 'review-loop')).kpi as Record<string, unknown> | undefined;
    const failureValues = [unreadable?.review_rounds_per_pr_p50, unreadable?.review_rounds_per_pr_p90, unreadable?.review_rounds_per_pr_max, unreadable?.review_round_rulings];
    if (JSON.stringify(failureValues) !== JSON.stringify([null, null, null, null]) || typeof unreadable?.review_round_rulings_error !== 'string') return simWorldFailure(`expected unreadable ledger as null with error, observed ${JSON.stringify(unreadable)}`, `expected unreadable ledger as null with error, observed ${JSON.stringify(unreadable)}`);
    writeFileSync(path, original);
    await withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
    const recovered = readReviewLoopState(agentHome(root, 'review-loop')).kpi as Record<string, unknown> | undefined;
    const recoveredPrs = (recovered?.review_round_rulings as typeof rulings)?.map(r => r.pr);
    if (JSON.stringify(recoveredPrs) !== JSON.stringify([9003, 9004, 9005])) return simWorldFailure(`expected recovered PRs [9003,9004,9005], observed ${JSON.stringify(recoveredPrs)}`, `expected recovered PRs [9003,9004,9005], observed ${JSON.stringify(recoveredPrs)}`);
    const replayRoot = join(ctx.universeRoot, 'entry-replay');
    const replay = await replayEntry(replayRoot);
    if (!replay.ok) return replay;
    const replayIo = liveReviewIo(replayRoot);
    if (!replayIo) return simWorldFailure('expected replay ledger policy, observed unavailable', 'expected replay ledger policy, observed unavailable');
    const replayEnv = { stateRoot: replayRoot, card };
    const replayLive = liveReviewLoopDeps(replayEnv);
    const replayBody = createReviewLoopBody(replayEnv, { ...replayLive, landRows: () => [], freeSlots: () => 0, result: () => null,
      authorFamilies: () => [], judgeRequests: () => [], trainRequests: () => [], identityKey: () => null });
    const replayLook = await withPolicies(card.policies, async () => replayBody.observe({ now, card } as BodyCtx));
    const replayKpi = readReviewLoopState(agentHome(replayRoot, 'review-loop')).kpi as Record<string, unknown> | undefined;
    const replayCounts = [replayKpi?.review_rounds_per_pr_p50, replayKpi?.review_rounds_per_pr_p90, replayKpi?.review_rounds_per_pr_max];
    if (JSON.stringify(replayCounts) !== JSON.stringify([6, 8, 8])) return simWorldFailure(`expected entry replay KPI [6,8,8], observed ${JSON.stringify(replayCounts)}`, `expected entry replay KPI [6,8,8], observed ${JSON.stringify(replayCounts)}`);
    const replayRulings = replayKpi?.review_round_rulings as typeof rulings;
    const replayRows = replayRulings?.map(r => [r.pr, r.verdict, r.prescription.actor, r.prescription.due]);
    const replayExpected = [[45501, 'prove', 'AUTHOR', '2027-01-04T02:00:00.000Z'], [45502, 'split', 'BRD', '2027-01-04T01:30:00.000Z'], [45503, 'delegate', 'REVIEW-LOOP', '2027-01-04T01:15:00.000Z'], [45504, 'prove', 'AUTHOR', '2027-01-04T02:00:00.000Z']];
    if (JSON.stringify(replayRows) !== JSON.stringify(replayExpected)) return simWorldFailure(`expected entry replay rulings ${JSON.stringify(replayExpected)}, observed ${JSON.stringify(replayRows)}`, `expected entry replay rulings ${JSON.stringify(replayExpected)}, observed ${JSON.stringify(replayRows)}`);
    await withPolicies(card.policies, async () => replayBody.observe({ now, card } as BodyCtx));
    const replayRepeat = readReviewLoopState(agentHome(replayRoot, 'review-loop')).kpi as Record<string, unknown> | undefined;
    const repeatedRows = (replayRepeat?.review_round_rulings as typeof rulings)?.map(r => [r.pr, r.verdict, r.prescription.actor, r.prescription.due]);
    if (JSON.stringify(repeatedRows) !== JSON.stringify(replayExpected)) return simWorldFailure(`expected repeated entry rulings ${JSON.stringify(replayExpected)}, observed ${JSON.stringify(repeatedRows)}`, `expected repeated entry rulings ${JSON.stringify(replayExpected)}, observed ${JSON.stringify(repeatedRows)}`);
    if (replayLook.subjects.filter(s => s.kind === 'review-round-ruling').length !== 4) return simWorldFailure(`expected 4 entry replay look subjects, observed ${JSON.stringify(replayLook.subjects)}`, `expected 4 entry replay look subjects, observed ${JSON.stringify(replayLook.subjects)}`);
    const replayDoorRows = replayRulings?.slice(0, 3).map(r => [r.prescription.door, r.prescription.verify]);
    if (JSON.stringify(replayDoorRows) !== JSON.stringify(expectedDoors)) return simWorldFailure(`expected entry prescription rows ${JSON.stringify(expectedDoors)}, observed ${JSON.stringify(replayDoorRows)}`, `expected entry prescription rows ${JSON.stringify(expectedDoors)}, observed ${JSON.stringify(replayDoorRows)}`);
    const replayLedgerBefore = replayIo.store.read();
    if (!replayLedgerBefore.ok) return simWorldFailure(`expected readable entry ledger, observed ${replayLedgerBefore.error}`, `expected readable entry ledger, observed ${replayLedgerBefore.error}`);
    const openCore = replayLedgerBefore.rows.filter(r => r.subject === '45501@b1bd5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' && (r.meta as { reviewed?: boolean })?.reviewed).at(-1);
    const openMust = (openCore?.meta as { must?: string[] } | undefined)?.must;
    const expectedOpenMust = ['앞 지적(직전 head must #1): parser returns the wrong value — 근거: parser returns the wrong value'];
    if (JSON.stringify(openMust) !== JSON.stringify(expectedOpenMust)) return simWorldFailure(`expected open core ${JSON.stringify(expectedOpenMust)}, observed ${JSON.stringify(openMust)}`, `expected open core ${JSON.stringify(expectedOpenMust)}, observed ${JSON.stringify(openMust)}`);
    const repairReplay = await replayEntry(replayRoot, true);
    if (!repairReplay.ok) return repairReplay;
    await withPolicies(card.policies, async () => replayBody.observe({ now, card } as BodyCtx));
    const repairKpi = readReviewLoopState(agentHome(replayRoot, 'review-loop')).kpi as Record<string, unknown> | undefined;
    const afterRepair = (repairKpi?.review_round_rulings as typeof rulings)?.map(r => r.pr);
    if (JSON.stringify(afterRepair) !== JSON.stringify([45501, 45502, 45503])) return simWorldFailure(`expected no ruling for repaired PR, observed ${JSON.stringify(afterRepair)}`, `expected PRs [45501,45502,45503], observed ${JSON.stringify(afterRepair)}`);
    ctx.recorder.event('rounds.verified', { observed, again, actualRows, replayCounts, replayRows });
    return { ok: true };
  },
}];
