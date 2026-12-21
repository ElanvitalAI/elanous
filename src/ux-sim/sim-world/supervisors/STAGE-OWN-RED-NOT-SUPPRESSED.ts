// STAGE-OWN-RED-NOT-SUPPRESSED (QW-3 · 12-18 TRAIN-MANAGER 진단 plans/TRAIN-MANAGER-DIAGNOSIS-1218.md). No shadow mode: the shipped
// stage-capacity fold (foldStageTable · shipped stage-capacity.yaml ⊕ liaison-map owners) ⊕ the shipped self-breach door (selfBreachTick ·
// shipped self-breach-levers.yaml) on a temp universe. Literal expectations (12-18 09:26Z latest.json readings).
//   REPLAY   land 10 < 50 · train loaded 10 < 56.6 with 25 cars queued (≥ 15) · hands working 22 of 29 live · expansion-capped hands 31.
//            before: front = hands («22 < 250») for good → TRAIN-MANAGER.train_throughput suppressed upstream:hands → value null → act 0.
//            now:    hands judged against the live ceiling 29 (7 idle hands · claimable 102 piled → still the front red · DSP's) · the
//                    expansion-capped 31 is an information line · TRAIN-MANAGER's OWN stage is red → breached (10 < 50 target · value 10).
//   STARVED  same table but the train queue empty → TM's stages starved → not judged → the door writes ONE held row with the reason
//            (upstream:hands / starved) · a second tick 5 min later writes none · 16 min later one more (held_every_min 15).
//   FULL     every live hand working (29 of 29) → hands is not below its reachable ceiling → never the front red on the 31 alone · the
//            GUARDIAN resource request stays and met.stage_hands = 0 (#48004 r1 edges).
// 세 얼굴: 관측 = latest.json(단계 unreachable · 기관 suppressed) ⊕ self-breach 원장 held 행 / 판단 근거 = stage-capacity.yaml
//   requests.resource_bound(live_hands_below_target) ⊕ self-breach-levers.yaml held_every_min / 수복과 인계 = 자기 단계 빨강이면 자기
//   지렛대 · 닿을 수 없는 손 목표는 수호자 자원 요청 행.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { foldStageTable, metMap, organFlow, type StageReadings } from '../../../kit/stage-capacity/index.js';
import { loadStageCapacity } from '../../../kit/stage-capacity/live.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { loadSelfBreachPolicy, selfBreachTick } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario } from '../types.js';

const id = 'STAGE-OWN-RED-NOT-SUPPRESSED';
const NOW = Date.parse('2026-12-18T09:26:28.000Z');
const today = (o: Partial<StageReadings> = {}): StageReadings => ({
  claimable: 102, handsWorking: 22, handsLive: 29, idleWithWork: null, submitsPerHour: 10, pregateGreensPerHour: 11, pregateRedsPerHour: 17,
  pregateWaiting: 2, pregateOldestMin: 4090, pregateRoom: 13, reviewRequestsPerHour: 20, reviewResultsPerHour: 15, reviewWaiting: 13, reviewOldestMin: 1299,
  trainTakenPerHour: 10, trainQueue: 25, landsPerHour: 10,
  window: { taken: 43, landed: 38, reviewResults: 125, reviewPassed: 74, pregateDone: 131, pregateGreen: 52, submits: 141, handsWorkingMean: 24.4 },
  reviewers: [{ reviewer: 'terra', assigned: 5, lastResultAt: NOW - 5 * 60_000 }], ...o,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'own red stage is never suppressed · unreachable hands target is information · held rows when not judged (12-18 09:26Z)',
  async run(ctx) {
    const policy = loadStageCapacity();
    const fails: string[] = [];
    // REPLAY
    const t = foldStageTable(today(), 50, policy, NOW);
    const hands = t.stages.find(s => s.id === 'hands')!;
    const tm = t.organs.find(o => o.actor === 'TRAIN-MANAGER' && o.kpi === 'train_throughput')!;
    ctx.recorder.event('own-red.replay', { verdict: t.verdict, hands, tm });
    if (hands.target !== 31 || !hands.unreachable || !/살아 있는 손 29/.test(hands.unreachable)) fails.push(`REPLAY hands target/info ${hands.target} · ${hands.unreachable}`);
    if (t.verdict.front !== 'hands' || !t.verdict.line.includes('정보: hands 목표 31 > 살아 있는 손 29')) fails.push(`REPLAY verdict ${t.verdict.line}`);
    if (tm.breached !== true || tm.suppressed || tm.value !== 10 || tm.target !== 50) fails.push(`REPLAY TM ${JSON.stringify(tm)} — own train stage red must breach`);
    if (!t.requests.some(q => q.stage === 'hands' && q.kind === 'resource' && /손 목표 31/.test(q.why))) fails.push('REPLAY the GUARDIAN resource request for the 31 is kept');
    // STARVED → held rows (dedup 15 min)
    const s = foldStageTable(today({ trainQueue: 0 }), 50, policy, NOW);
    const flow = organFlow(s, 'TRAIN-MANAGER', 'train_throughput');
    const root = join(ctx.universeRoot, 'held');
    const pol = loadSelfBreachPolicy();
    for (const min of [0, 5, 16]) selfBreachTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: new Date(NOW + min * 60_000), flow, levers: {}, policy: pol });
    const rows = readFileSync(selfBreachLogPath(root, 'TRAIN-MANAGER'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { result: string; at: string; why: string });
    ctx.recorder.event('own-red.held', { flow, rows });
    if (flow?.value !== null || !flow?.held) fails.push(`STARVED flow ${JSON.stringify(flow)} — unjudged with a reason`);
    if (rows.length !== 2 || rows.some(r => r.result !== 'held') || rows[1]!.at !== new Date(NOW + 16 * 60_000).toISOString() || !rows[0]!.why.includes(flow?.held ?? '?'))
      fails.push(`STARVED held rows ${JSON.stringify(rows)} — two (0 · 16 min) with the reason`);
    // FULL
    const f = foldStageTable(today({ handsWorking: 29, claimable: 102 }), 50, policy, NOW);
    ctx.recorder.event('own-red.full', { verdict: f.verdict });
    if (f.verdict.front === 'hands') fails.push(`FULL hands front on the unreachable 31 alone: ${f.verdict.line}`);
    // #48004 r1 edges: the GUARDIAN resource request stays (lands short) · the hands stage is not «met» on the unreachable target
    if (!f.requests.some(q => q.stage === 'hands' && q.kind === 'resource' && /손 목표 31/.test(q.why))) fails.push('FULL the GUARDIAN resource request for the 31 is kept');
    if (metMap(f).stage_hands !== 0) fails.push(`FULL met.stage_hands ${metMap(f).stage_hands} ≠ 0`);
    return fails.length ? { ok: false, diff: fails.join(' · ') } : { ok: true };
  },
}];
