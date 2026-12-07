// SIM-WORLD supervisors · SEMINAR-REHEARSAL-WIN16 (0.4.4 P0 · PLAN-DESKTOP-DEC-FEB-1203 §7):
// The 01-04 세미나 scenario rehearsal for the 경동기획 수강생 profile (Windows 노트북 16GB ·
// 구독 1개). Verifies, per seed 1..5 on both engines:
//   1) the sim-only rehearsal record (profile → five pillars → demo-els surfaces → memory
//      ceiling) advances in order with per-stage events and PASSes its budget checks;
//   2) every violation record (non-Windows profile, under-16GB, multi-subscription, missing
//      ConPTY, empty suggestion, invisible workers, dead graph drilldown, dead elan card,
//      9-split demo, missing z-card, over-budget resident, over-cap els, sim-prefixed live id,
//      over-5-minute live first task) fails closed at its stage — run() stops at the first
//      failure and the verdict never passes;
//   3) sim honesty: the live-trial step itself is only reachable with a live-issued id —
//      a sim run must stop at memory-16gb-scene with verdict 'incomplete' (시뮬은 실기를
//      주장하지 않는다), while a live-issued record with a within-budget first task PASSes.
import {
  createSeminarRehearsalWin16,
  SEMINAR_REHEARSAL_WIN16_PILLARS,
  type SeminarRehearsalWin16Stage,
} from '../../../../apps/desktop/src/seminar-rehearsal-win16.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const PROFILE_STEP = { os: 'windows', ramGb: 16, subscriptions: 1 };

export const SIM_STEPS: readonly unknown[] = [
  PROFILE_STEP,
  { terminalOpened: true, conpty: true, projectFolder: 'C:\\Projects\\beta' },
  { failedCommandCaptured: true, suggestionText: 'pnpm 설치가 실패했습니다. node_modules를 지우고 다시 시도하세요.' },
  { workersVisible: 3, progressVisible: true },
  { flowingNodes: 2, blockedNodeDrilldown: true },
  { elanCardAlive: true, supervisingText: '판정국 승인 대기 감독 중', nextActionText: '다음 칸 배정' },
  { tileSplit: 4, zOverlayApprovalCard: true, orchestrationScene: 'map-reduce' },
  { residentMb: 460, elsMb: 38 },
];

interface FailRecord {
  readonly label: string;
  readonly steps: readonly unknown[];
}

const failRecords: readonly FailRecord[] = [
  {
    label: 'non-windows-profile',
    steps: [{ os: 'darwin', ramGb: 16, subscriptions: 1 }],
  },
  {
    label: 'under-16gb-profile',
    steps: [{ os: 'windows', ramGb: 8, subscriptions: 1 }],
  },
  {
    label: 'multi-subscription-profile',
    steps: [{ os: 'windows', ramGb: 16, subscriptions: 3 }],
  },
  {
    label: 'missing-conpty',
    steps: [PROFILE_STEP, { terminalOpened: true, conpty: false, projectFolder: '/mnt/c/beta' }],
  },
  {
    label: 'empty-suggestion',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      { failedCommandCaptured: true, suggestionText: '   ' },
    ],
  },
  {
    label: 'invisible-workers',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      { workersVisible: 1, progressVisible: true },
    ],
  },
  {
    label: 'no-graph-drilldown',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      { flowingNodes: 2, blockedNodeDrilldown: false },
    ],
  },
  {
    label: 'dead-elan-card',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      { elanCardAlive: false, supervisingText: 'x', nextActionText: 'y' },
    ],
  },
  {
    label: 'nine-split-demo',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      { tileSplit: 9, zOverlayApprovalCard: true, orchestrationScene: 'map-reduce' },
    ],
  },
  {
    label: 'missing-z-card',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      { tileSplit: 4, zOverlayApprovalCard: false, orchestrationScene: 'map-reduce' },
    ],
  },
  {
    label: 'over-budget-resident',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      SIM_STEPS[6]!,
      { residentMb: 501, elsMb: 38 },
    ],
  },
  {
    label: 'over-cap-els',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      SIM_STEPS[6]!,
      { residentMb: 460, elsMb: 51 },
    ],
  },
  {
    label: 'sim-prefixed-live-id',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      SIM_STEPS[6]!,
      SIM_STEPS[7]!,
      { liveTrialId: 'sim-seed-1-fake', liveTrialOk: true, firstTaskMs: 120_000 },
    ],
  },
  {
    label: 'over-5min-live-first-task',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      SIM_STEPS[5]!,
      SIM_STEPS[6]!,
      SIM_STEPS[7]!,
      { liveTrialId: 'live-2026-12-23-trainee-042', liveTrialOk: true, firstTaskMs: 300_001 },
    ],
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SEMINAR-REHEARSAL-WIN16',
    title:
      'SEMINAR-REHEARSAL-WIN16: 경동기획 수강생 꼴(Windows 16GB · 구독 1) 리허설 래더 — five pillars + els demo surfaces + 16GB memory ceiling with fail-closed rejections; sim never claims the live trial',
    async run(ctx) {
      // 1. Sim-only rehearsal: all sim stages advance in order, stop before the live trial.
      const ladder = createSeminarRehearsalWin16();
      const simRun = ladder.run(SIM_STEPS);
      if (!simRun.ok) return fail('sim-run', `seed ${ctx.seed}: ${simRun.reason ?? '(no reason)'}`);
      if (ladder.state.stage !== 'memory-16gb-scene') {
        return fail(
          'sim-stage',
          `seed ${ctx.seed}: stage=${ladder.state.stage} expected=memory-16gb-scene (시뮬은 실기 직전에 멈춘다)`,
        );
      }
      const expectedStages: readonly SeminarRehearsalWin16Stage[] = [
        'profile-checked',
        'pillar-pty-workbench',
        'pillar-pty-intelligence',
        'pillar-workers',
        'pillar-graph-runner',
        'pillar-elan',
        'demo-els-surfaces',
        'memory-16gb-scene',
      ];
      if (JSON.stringify(ladder.state.events.map((e) => e.stage)) !== JSON.stringify(expectedStages)) {
        return fail('sim-events', `seed ${ctx.seed}: ${JSON.stringify(ladder.state.events.map((e) => e.stage))}`);
      }
      const simVerdict = ladder.verdict();
      if (simVerdict.ok) {
        return fail('sim-honesty', `seed ${ctx.seed}: sim-only run must never PASS (시뮬은 실기를 주장하지 않는다)`);
      }

      // 2. Live-issued record with a within-budget first task PASSes.
      const liveLadder = createSeminarRehearsalWin16();
      const liveRun = liveLadder.run([
        ...SIM_STEPS,
        { liveTrialId: `live-2026-12-23-kyeongdong-${ctx.seed}`, liveTrialOk: true, firstTaskMs: 150_000 + ctx.seed * 10_000 },
      ]);
      if (!liveRun.ok) return fail('live-run', `seed ${ctx.seed}: ${liveRun.reason ?? '(no reason)'}`);
      const liveVerdict = liveLadder.verdict();
      if (!liveVerdict.ok) {
        return fail('live-verdict', `seed ${ctx.seed}: ${liveVerdict.reason ?? '(no reason)'}`);
      }
      if (liveVerdict.pillars !== SEMINAR_REHEARSAL_WIN16_PILLARS.length) {
        return fail('live-pillars', `seed ${ctx.seed}: pillars=${liveVerdict.pillars}`);
      }

      // 3. Fail-closed: each violation stops the ladder at the first failing step.
      for (const record of failRecords) {
        const bad = createSeminarRehearsalWin16();
        const run = bad.run(record.steps);
        if (run.ok) return fail('fail-open', `seed ${ctx.seed} ${record.label}: expected rejection, got ok`);
        if (bad.verdict().ok) {
          return fail('fail-verdict-passed', `seed ${ctx.seed} ${record.label}: verdict must not pass`);
        }
        const stages: readonly SeminarRehearsalWin16Stage[] = [
          'ready',
          'profile-checked',
          'pillar-pty-workbench',
          'pillar-pty-intelligence',
          'pillar-workers',
          'pillar-graph-runner',
          'pillar-elan',
          'demo-els-surfaces',
          'memory-16gb-scene',
        ];
        const expectedStage = stages[record.steps.length - 1]!;
        if (bad.state.stage !== expectedStage) {
          return fail(
            'fail-stage-advanced',
            `seed ${ctx.seed} ${record.label}: stage=${bad.state.stage} expected=${expectedStage} reason=${run.reason ?? '(none)'}`,
          );
        }
      }

      ctx.recorder.event('sup:seminar-rehearsal-win16', {
        seed: ctx.seed,
        pillars: SEMINAR_REHEARSAL_WIN16_PILLARS.length,
        failClosed: failRecords.length,
        liveTrialSimClaim: 'rejected',
      });
      return { ok: true };
    },
  },
];
