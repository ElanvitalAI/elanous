// GOAL-STAGE-FRONT-RED-REACHABLE-TARGET-PROOF — Stage front red reachable target proof
// Exercises the shipped stage-capacity + self-breach entrypoints (stageCapacityTick, readLatestTable,
// stageFlowRead, selfBreachTick) with synthetic 12-18 09:26Z ledger fixtures in ctx.universeRoot.
// No real network, login, keys, or payments; writes nothing outside ctx.universeRoot; closes/cleans in finally.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { loadSelfBreachPolicy, selfBreachTick } from '../../../kit/elan-organ/self-breach-act.js';
import { metMap, organFlow } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity, readLatestTable, stageCapacityTick, stageFlowRead } from '../../../kit/stage-capacity/live.js';
import type { OutputIo } from '../../../kit/stage-capacity/output.js';
import { wholeThenBrokenOffThenWhole } from '../clean-second-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'GOAL-STAGE-FRONT-RED-REACHABLE-TARGET-PROOF';
const NOW = Date.parse('2026-12-18T09:26:28.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

function writeJson(path: string, data: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2));
}

function writeJsonl(path: string, rows: readonly unknown[]): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}

function seed1218Fixture(root: string, opts: { handsWorking?: number; corruptLatest?: boolean } = {}): OutputIo {
  const handsWorking = opts.handsWorking ?? 22;
  const handsIdle = 29 - handsWorking;
  const atIso = new Date(NOW - MIN).toISOString();
  const windowStartIso = new Date(NOW - 6 * HOUR).toISOString();
  const earlyIso = new Date(NOW - 3 * HOUR).toISOString();
  const recentIso = new Date(NOW - 30 * MIN).toISOString();

  // 1. fed-state/snapshots/latest.json & situation.json
  if (opts.corruptLatest) {
    mkdirSync(join(root, 'fed-state', 'snapshots'), { recursive: true });
    writeFileSync(join(root, 'fed-state', 'snapshots', 'latest.json'), '{broken json');
  } else {
    writeJson(join(root, 'fed-state', 'snapshots', 'latest.json'), {
      at: atIso,
      totals: { hands: { working: handsWorking, idle: handsIdle, holding: 0, noPane: 0 } },
    });
  }
  writeJson(join(root, 'fed-state', 'snapshots', 'situation.json'), {
    at: atIso,
    readyCells: 102,
    readyToClaimPerH: 20,
  });

  // 2. gate-desk/events.jsonl (141 submits over 6h, 131 done with 52 green; 10 submits & 11 green / 17 red in last hour; 2 open)
  const deskRows: unknown[] = [];
  for (let i = 0; i < 131; i++) {
    const ts = i < 10 ? recentIso : i === 10 ? windowStartIso : earlyIso;
    const key = `k-${i}`;
    deskRows.push({ at: ts, kind: 'pregate-light', key, ev: 'submitted', by: 'HAND-01' });
    const isRecentDone = i < 28;
    const doneTs = isRecentDone ? recentIso : i === 28 ? windowStartIso : earlyIso;
    const rc = isRecentDone ? (i < 11 ? 0 : 1) : (i < 28 + 41 ? 0 : 1);
    deskRows.push({ at: doneTs, kind: 'pregate-light', key, ev: 'done', rc });
  }
  for (let i = 131; i < 141; i++) {
    const key = `k-${i}`;
    deskRows.push({ at: earlyIso, kind: 'pregate-light', key, ev: 'submitted', by: 'HAND-01' });
  }
  writeJsonl(join(root, 'gate-desk', 'events.jsonl'), deskRows);
  writeJson(join(root, 'gate-desk', 'last-scale.json'), {
    at: atIso,
    lanes: [{ lane: 'pregate', queued: 2, room: 13, running: 0 }],
  });

  // 3. stage-ledger/review.jsonl (125 results in 6h: 74 pass, 51 fail author-card; 15 results & 20 requests in last hour; 13 waiting)
  const reviewRows: unknown[] = [];
  for (let i = 0; i < 125; i++) {
    const ts = i < 15 ? recentIso : i === 15 ? windowStartIso : earlyIso;
    const verdict = i < 74 ? 'pass' : 'fail';
    const disposition = i < 74 ? 'clear' : 'author-card';
    reviewRows.push({
      at: ts,
      subject: `${1000 + i}@head${i}`,
      meta: { state: 'result', reviewed: true, verdict, disposition, reviewer: 'terra' },
    });
  }
  const reviewReqIso = new Date(NOW - 10 * MIN).toISOString();
  for (let i = 0; i < 20; i++) {
    reviewRows.push({ at: reviewReqIso, subject: `${2000 + i}@head${i}`, meta: { state: 'requested' } });
    if (i >= 13) {
      reviewRows.push({ at: reviewReqIso, subject: `${2000 + i}@head${i}`, meta: { state: 'result', reviewed: false, verdict: 'pass', reviewer: 'terra' } });
    }
  }
  reviewRows.push({ at: new Date(NOW - 10 * MIN).toISOString(), subject: '2000@head0', meta: { state: 'assigned', reviewer: 'terra' } });
  reviewRows.push({ at: new Date(NOW - 5 * MIN).toISOString(), subject: '2000@head0', meta: { state: 'result', reviewed: false, verdict: 'pass', reviewer: 'terra' } });
  writeJsonl(join(root, 'stage-ledger', 'review.jsonl'), reviewRows);

  // 4. land-graph/train.jsonl (43 taken, 38 landed over 6h; 10 taken & 10 landed in last hour)
  const trainRows: unknown[] = [];
  const earlyPrs = Array.from({ length: 33 }, (_, i) => 100 + i);
  const recentPrs = Array.from({ length: 10 }, (_, i) => 200 + i);
  trainRows.push({ at: windowStartIso, event: 'train.take', prs: earlyPrs });
  for (const pr of earlyPrs.slice(0, 28)) trainRows.push({ at: earlyIso, event: 'train.landed', pr });
  trainRows.push({ at: recentIso, event: 'train.take', prs: recentPrs });
  for (const pr of recentPrs) trainRows.push({ at: recentIso, event: 'train.landed', pr });
  writeJsonl(join(root, 'land-graph', 'train.jsonl'), trainRows);

  // 5. stage-capacity/desired.jsonl seed for handsWorkingMean = 29.2 -> hand_pr_cycle_h = 29.2 / (141/6) = 1.243 -> demand = 250
  writeJsonl(join(root, 'stage-capacity', 'desired.jsonl'), [
    { at: windowStartIso, stages: [{ id: 'hands', value: 31 }] },
    { at: earlyIso, stages: [{ id: 'hands', value: 31 }] },
    { at: earlyIso, stages: [{ id: 'hands', value: 31 }] },
    { at: recentIso, stages: [{ id: 'hands', value: 31 }] },
  ]);

  // 6. Fake OutputIo (no network / no gh): 10 created PRs in last hour, 50 closed (15 merged -> pr_lands = 0.3), 10 landed commits in last hour
  return {
    pulls: (page) => (page === 1 ? recentPrs.map(number => ({ number, created_at: recentIso })) : []),
    closed: () => Array.from({ length: 50 }, (_, i) => ({
      closed_at: recentIso,
      merged_at: i < 15 ? recentIso : null,
      updated_at: recentIso,
    })),
    git: () => null,
    commits: () => recentPrs.map(pr => ({ sha: `sha-${pr}`, pr })),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'Stage front red reachable target proof (12-18 09:26Z replay)',
    run: context => wholeThenBrokenOffThenWhole(context, 'stage-front-red.replay', async ctx => {
      const root = join(ctx.universeRoot, `run-s${ctx.seed}`);
      const fails: string[] = [];
      try {
        const policy = loadStageCapacity();
        const selfPolicy = loadSelfBreachPolicy();

        // Case 1 (C1 / U1): Replay 12-18 09:26Z through shipped stageCapacityTick
        const replayRoot = join(root, 'replay');
        const output = seed1218Fixture(replayRoot, { handsWorking: 22 });
        const table = stageCapacityTick(replayRoot, NOW, 50, {
          output,
          idleWithWork: 0,
          pregateWaiting: 2,
          pregateRoom: 13,
          landsPerHour: 10,
          trainQueue: 25,
        }, policy);

        const hands = table.stages.find(s => s.id === 'hands');
        const train = table.stages.find(s => s.id === 'train');
        const tm = table.organs.find(o => o.actor === 'TRAIN-MANAGER' && o.kpi === 'train_throughput');
        const rl = table.organs.find(o => o.actor === 'REVIEW-LOOP' && o.kpi === 'review_throughput');
        const gd = table.organs.find(o => o.actor === 'GATE-DESK' && o.kpi === 'pregate_throughput');
        const tmFlow = stageFlowRead(replayRoot, 'TRAIN-MANAGER', 'train_throughput', new Date(NOW));
        const rlFlow = organFlow(table, 'REVIEW-LOOP', 'review_throughput');
        const gdFlow = organFlow(table, 'GATE-DESK', 'pregate_throughput');

        ctx.recorder.event('stage-front-red.replay', {
          verdict: table.verdict,
          handsDemand: table.aux.hands_demand,
          hands,
          train,
          tm,
          rl,
          gd,
          tmFlow,
          rlFlow,
          gdFlow,
        });

        // C1: hands is front red, unreachable target treated as resource info only (live 29 + cap 2 = 31, aux demand = 250)
        if (table.verdict.front !== 'hands') fails.push(`verdict.front=${table.verdict.front} expected hands`);
        if (table.aux.hands_demand !== 250) fails.push(`aux.hands_demand=${table.aux.hands_demand} expected 250`);
        if (hands?.target !== 31 || !hands.unreachable || !/살아 있는 손 29/.test(hands.unreachable)) {
          fails.push(`hands target/unreachable=${hands?.target}/${hands?.unreachable} expected 31 + live 29 info`);
        }
        if (!table.verdict.line.includes('정보: hands 목표 31 > 살아 있는 손 29')) {
          fails.push(`verdict.line missing resource info: ${table.verdict.line}`);
        }
        if (!table.requests.some(q => q.stage === 'hands' && q.kind === 'resource' && q.to === 'GUARDIAN')) {
          fails.push('missing GUARDIAN resource request for unreachable hands target');
        }

        // C1: downstream REVIEW-LOOP & GATE-DESK throughput suppressed (value null -> act 0)
        if (rl?.suppressed !== 'upstream:hands' || rl.breached !== null || rlFlow?.value !== null) {
          fails.push(`REVIEW-LOOP expected suppressed upstream:hands (value null), got ${JSON.stringify(rl)} / ${JSON.stringify(rlFlow)}`);
        }
        if (gd?.suppressed !== 'upstream:hands' || gd.breached !== null || gdFlow?.value !== null) {
          fails.push(`GATE-DESK expected suppressed upstream:hands (value null), got ${JSON.stringify(gd)} / ${JSON.stringify(gdFlow)}`);
        }

        // C1 / U1: TM own stage train is red (queue 25 >= 15) -> unsuppressed, breached=true, value=10, target=50
        if (!train || train.queue !== 25 || train.queueNeed !== 15 || train.red !== true) {
          fails.push(`train stage expected queue=25 queueNeed=15 red=true, got ${JSON.stringify(train)}`);
        }
        if (!tm || tm.suppressed !== undefined || tm.breached !== true || tm.value !== 10 || tm.target !== 50) {
          fails.push(`TRAIN-MANAGER expected unsuppressed breached=true value=10 target=50, got ${JSON.stringify(tm)}`);
        }
        if (!tmFlow || tmFlow.value !== 10 || tmFlow.target !== 50 || tmFlow.held !== undefined) {
          fails.push(`stageFlowRead(TRAIN-MANAGER) expected value=10 target=50 without held, got ${JSON.stringify(tmFlow)}`);
        }

        // #48249: a review that sends work back asks for one more check, not for one more new PR. Rates of the replay: 43 taken and 38 landed,
        // 74 of 125 reviews passed, 15 of 50 closed PRs landed; the goal is 50 landings an hour.
        const target = (id: string) => table.stages.find(s => s.id === id)?.target ?? null;
        const near = (value: number | null, expected: number) => value !== null && Math.abs(value - expected) < 0.2;
        const passed = 74 / 125;
        if (!near(target('impl'), 50 / 0.3)) fails.push(`impl target=${target('impl')} expected ${50 / 0.3}: a review that sends work back asks for no new PR`);
        if (!near(target('pregate'), 50 + 50 / passed * (1 - passed))) fails.push(`pregate target=${target('pregate')} expected ${50 + 50 / passed * (1 - passed)}: every repair is checked again`);
        const noReviewRoot = join(root, 'no-review');
        const noReviewOutput = seed1218Fixture(noReviewRoot, { handsWorking: 22 });
        rmSync(join(noReviewRoot, 'stage-ledger', 'review.jsonl'));
        const noReview = stageCapacityTick(noReviewRoot, NOW, 50, { output: noReviewOutput, idleWithWork: 0, pregateWaiting: 2, pregateRoom: 13, landsPerHour: 10, trainQueue: 25 }, policy);
        for (const id of ['review', 'pregate', 'hands']) {
          const unread = noReview.stages.find(s => s.id === id);
          if (unread?.target !== null) fails.push(`${id} target=${unread?.target} expected none while the share of passed reviews is not known`);
        }

        // C1: suppressed/unjudged organ writes held row (0 actions) and dedups at 15 min
        const heldRoot = join(root, 'held');
        const starvedOutput = seed1218Fixture(heldRoot, { handsWorking: 22 });
        const starvedTable = stageCapacityTick(heldRoot, NOW, 50, {
          output: starvedOutput,
          idleWithWork: 0,
          pregateWaiting: 2,
          pregateRoom: 13,
          landsPerHour: 10,
          trainQueue: 0,
        }, policy);
        const starvedTmFlow = organFlow(starvedTable, 'TRAIN-MANAGER', 'train_throughput');
        const heldPulls: string[] = [];
        const heldLevers = Object.fromEntries(selfPolicy.actors['TRAIN-MANAGER']!.levers.map(({ lever }) => [lever, { pull: () => { heldPulls.push(lever); return { ok: true, why: 'synthetic' }; } }]));
        for (const min of [0, 5, 16]) {
          selfBreachTick({ stateRoot: heldRoot, actor: 'TRAIN-MANAGER', now: new Date(NOW + min * MIN), flow: starvedTmFlow, levers: heldLevers, policy: selfPolicy });
        }
        if (heldPulls.length !== 0) fails.push(`a held organ must not act, pulled ${heldPulls.join()}`);
        // The same levers do act once the organ is judged: the train of the replay is under its goal.
        const judgedRoot = join(root, 'judged');
        selfBreachTick({ stateRoot: judgedRoot, actor: 'TRAIN-MANAGER', now: new Date(NOW), flow: tmFlow, levers: heldLevers, policy: selfPolicy });
        if (heldPulls.length === 0) fails.push('the judged organ under its goal pulled no lever, so «no action» of the held one proves nothing');
        const heldRows = readFileSync(selfBreachLogPath(heldRoot, 'TRAIN-MANAGER'), 'utf8')
          .split('\n').filter(Boolean).map(l => JSON.parse(l) as { result: string; at: string; why: string });
        ctx.recorder.event('stage-front-red.held', { starvedTmFlow, heldRows });
        if (starvedTmFlow?.value !== null || !starvedTmFlow?.held) {
          fails.push(`starved TM flow expected null with held reason, got ${JSON.stringify(starvedTmFlow)}`);
        }
        if (heldRows.length !== 2 || heldRows.some(r => r.result !== 'held')) {
          fails.push(`expected 2 held rows (0m, 16m), got ${JSON.stringify(heldRows)}`);
        }

        // Edge FULL: all 29 live hands working -> hands not front red on unreachable target alone, resource request kept, met.stage_hands = 0
        const fullRoot = join(root, 'full');
        const fullOutput = seed1218Fixture(fullRoot, { handsWorking: 29 });
        const fullTable = stageCapacityTick(fullRoot, NOW, 50, {
          output: fullOutput,
          idleWithWork: 0,
          pregateWaiting: 2,
          pregateRoom: 13,
          landsPerHour: 10,
          trainQueue: 25,
        }, policy);
        if (fullTable.verdict.front === 'hands') {
          fails.push(`FULL hands must not be front red when 29/29 live hands work: ${fullTable.verdict.line}`);
        }
        if (metMap(fullTable).stage_hands !== 0) {
          fails.push(`FULL met.stage_hands=${metMap(fullTable).stage_hands} expected 0`);
        }

        if (!fullTable.requests.some(q => q.stage === 'hands' && q.kind === 'resource' && q.to === 'GUARDIAN')) {
          fails.push(`FULL the request for more hands must still go to GUARDIAN: ${JSON.stringify(fullTable.requests)}`);
        }

        // E1: failed fixture read cannot count as successful replay
        const corruptTableRoot = join(root, 'corrupt-table');
        mkdirSync(join(corruptTableRoot, 'stage-capacity'), { recursive: true });
        writeFileSync(join(corruptTableRoot, 'stage-capacity', 'latest.json'), '{broken');
        const corruptRead = readLatestTable(corruptTableRoot, NOW, 30);
        const corruptFlow = stageFlowRead(corruptTableRoot, 'TRAIN-MANAGER', 'train_throughput', new Date(NOW));
        const missingFlow = stageFlowRead(join(root, 'missing-table'), 'TRAIN-MANAGER', 'train_throughput', new Date(NOW));

        const corruptSnapRoot = join(root, 'corrupt-snap');
        const corruptSnapOutput = seed1218Fixture(corruptSnapRoot, { corruptLatest: true });
        const corruptSnapTable = stageCapacityTick(corruptSnapRoot, NOW, 50, {
          output: corruptSnapOutput,
          idleWithWork: 0,
          pregateWaiting: 2,
          pregateRoom: 13,
          landsPerHour: 10,
          trainQueue: 25,
        }, policy);
        ctx.recorder.event('stage-front-red.failed-read', {
          corruptRead,
          corruptFlow,
          missingFlow,
          corruptSnapVerdict: corruptSnapTable.verdict,
        });
        if (corruptRead !== null || corruptFlow !== null || missingFlow !== null) {
          fails.push(`E1 corrupt/missing stage-capacity/latest.json must return null, got ${JSON.stringify({ corruptRead, corruptFlow, missingFlow })}`);
        }
        if (corruptSnapTable.verdict.state !== 'held' || corruptSnapTable.stages.find(s => s.id === 'hands')?.value !== null) {
          fails.push(`E1 corrupt fed-state/snapshots/latest.json must hold verdict, got ${JSON.stringify(corruptSnapTable.verdict)}`);
        }

        ctx.recorder.event('simkit.metric', { tasks: 4, completed: fails.length === 0 ? 4 : 0, hints: 0, calls: 0, costUsd: 0 });
        if (fails.length) return simWorldFailure(fails.join(' · '), fails.join(' · '));
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, true),
  },
];
