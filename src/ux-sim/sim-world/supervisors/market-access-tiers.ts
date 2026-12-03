// SIM-WORLD supervisors · MARKET-ACCESS-TIERS (0.4.5 P0 · ROADMAP §128 «마켓 접근 등급» — 대표 12-03 08:1x 권고안):
// The market access tier ladder for the desktop market scene (free|paid · 8GB+). Verifies, per seed 1..5
// on both engines:
//   1) the sim-only access record (profile → free-browse → third-party → first-party → member-only →
//      sell-upload) advances in order with per-stage events;
//   2) every violation record (non-market scene, invalid plan, under-8GB, wrong row, closed free
//      browse, closed third-party, fee-figure exposure, free-tier included, trial overrun, free open
//      on member-only, paid non-open on member-only, closed sell-upload, fee exposure on sell, sim-
//      prefixed purchase id) fails closed at its stage — run() stops at the first failure and the
//      verdict never passes;
//   3) sim honesty: the live-purchase step itself is only reachable with a live-issued id — a sim run
//      must stop at sell-upload-verified with the verdict failing (시뮬은 실기를 주장하지 않는다),
//      while a live-issued record PASSes.
import {
  createMarketAccessTiers,
  MARKET_ACCESS_TIERS_FREE_TRIAL_LIMIT,
  type MarketAccessTiersStage,
} from '../../../../apps/desktop/src/market-access-tiers.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const PROFILE_STEP = { market: 'desktop-market', plan: 'free', ramGb: 16 };

const SIM_STEPS: readonly unknown[] = [
  PROFILE_STEP,
  { row: 'free-plugins-packs-templates', access: 'open' },
  { row: 'third-party-paid-per-item', access: 'open', feeText: '판매자가 정한 가격 (수수료 정책은 비공개)' },
  { row: 'first-party-premium', plan: 'free', access: 'trial', trialUses: 1 },
  { row: 'member-only-early-access', plan: 'free', access: 'closed' },
  { row: 'sell-upload', access: 'open', feeText: '플랫폼 수수료 (우대 정책은 비공개)' },
];

interface FailRecord {
  readonly label: string;
  readonly steps: readonly unknown[];
}

const failRecords: readonly FailRecord[] = [
  {
    label: 'non-market-scene',
    steps: [{ market: 'web-market', plan: 'free', ramGb: 16 }],
  },
  {
    label: 'invalid-plan-profile',
    steps: [{ market: 'desktop-market', plan: 'enterprise', ramGb: 16 }],
  },
  {
    label: 'under-8gb-profile',
    steps: [{ market: 'desktop-market', plan: 'free', ramGb: 4 }],
  },
  {
    label: 'wrong-row-free-browse',
    steps: [PROFILE_STEP, { row: 'third-party-paid-per-item', access: 'open' }],
  },
  {
    label: 'closed-free-browse',
    steps: [PROFILE_STEP, { row: 'free-plugins-packs-templates', access: 'closed' }],
  },
  {
    label: 'closed-third-party',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      { row: 'third-party-paid-per-item', access: 'closed' },
    ],
  },
  {
    label: 'fee-figure-exposure-third-party',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      { row: 'third-party-paid-per-item', access: 'open', feeText: 'fee: 30% + US$ 0.30' },
    ],
  },
  {
    label: 'free-tier-included',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      { row: 'first-party-premium', plan: 'free', access: 'included' },
    ],
  },
  {
    label: 'trial-limit-overrun',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      {
        row: 'first-party-premium',
        plan: 'free',
        access: 'trial',
        trialUses: MARKET_ACCESS_TIERS_FREE_TRIAL_LIMIT + 1,
      },
    ],
  },
  {
    label: 'paid-not-included-first-party',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      { row: 'first-party-premium', plan: 'paid', access: 'trial' },
    ],
  },
  {
    label: 'free-open-member-only',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      { row: 'member-only-early-access', plan: 'free', access: 'open' },
    ],
  },
  {
    label: 'paid-closed-member-only',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      { row: 'member-only-early-access', plan: 'paid', access: 'closed' },
    ],
  },
  {
    label: 'closed-sell-upload',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      { row: 'sell-upload', access: 'closed' },
    ],
  },
  {
    label: 'fee-figure-exposure-sell-upload',
    steps: [
      PROFILE_STEP,
      SIM_STEPS[1]!,
      SIM_STEPS[2]!,
      SIM_STEPS[3]!,
      SIM_STEPS[4]!,
      { row: 'sell-upload', access: 'open', feeText: '수수료율 20%' },
    ],
  },
  {
    label: 'sim-prefixed-purchase-id',
    steps: [
      ...SIM_STEPS,
      { livePurchaseId: 'sim-seed-1-fake' },
    ],
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MARKET-ACCESS-TIERS',
    title:
      'MARKET-ACCESS-TIERS: 마켓 접근 등급 래더 — free-browse → third-party → first-party → member-only → sell-upload with fail-closed rejections; sim never claims the live purchase',
    async run(ctx) {
      // 1. Sim-only access: all sim stages advance in order, stop before the live purchase.
      const ladder = createMarketAccessTiers();
      const simRun = ladder.run(SIM_STEPS);
      if (!simRun.ok) return fail('sim-run', `seed ${ctx.seed}: ${simRun.reason ?? '(no reason)'}`);
      if (ladder.state.stage !== 'sell-upload-verified') {
        return fail(
          'sim-stage',
          `seed ${ctx.seed}: stage=${ladder.state.stage} expected=sell-upload-verified (시뮬은 실기 직전에 멈춘다)`,
        );
      }
      const expectedStages: readonly MarketAccessTiersStage[] = [
        'market-tier-profile-checked',
        'free-browse-verified',
        'third-party-purchase-verified',
        'first-party-premium-verified',
        'member-only-verified',
        'sell-upload-verified',
      ];
      if (JSON.stringify(ladder.state.events.map((e) => e.stage)) !== JSON.stringify(expectedStages)) {
        return fail('sim-events', `seed ${ctx.seed}: ${JSON.stringify(ladder.state.events.map((e) => e.stage))}`);
      }
      const simVerdict = ladder.verdict();
      if (simVerdict.ok) {
        return fail('sim-honesty', `seed ${ctx.seed}: sim-only run must never PASS (시뮬은 실기를 주장하지 않는다)`);
      }

      // 2. Live-issued record PASSes.
      const liveLadder = createMarketAccessTiers();
      const liveRun = liveLadder.run([
        ...SIM_STEPS,
        { livePurchaseId: `live-purchase-2026-12-30-market-${ctx.seed}` },
      ]);
      if (!liveRun.ok) return fail('live-run', `seed ${ctx.seed}: ${liveRun.reason ?? '(no reason)'}`);
      const liveVerdict = liveLadder.verdict();
      if (!liveVerdict.ok) {
        return fail('live-verdict', `seed ${ctx.seed}: ${liveVerdict.reason ?? '(no reason)'}`);
      }
      if (liveVerdict.rows !== 5) {
        return fail('live-rows', `seed ${ctx.seed}: rows=${liveVerdict.rows}`);
      }

      // 3. Fail-closed: each violation stops the ladder at the first failing step.
      for (const record of failRecords) {
        const bad = createMarketAccessTiers();
        const run = bad.run(record.steps);
        if (run.ok) return fail('fail-open', `seed ${ctx.seed} ${record.label}: expected rejection, got ok`);
        if (bad.verdict().ok) {
          return fail('fail-verdict-passed', `seed ${ctx.seed} ${record.label}: verdict must not pass`);
        }
        const stages: readonly MarketAccessTiersStage[] = [
          'ready',
          'market-tier-profile-checked',
          'free-browse-verified',
          'third-party-purchase-verified',
          'first-party-premium-verified',
          'member-only-verified',
          'sell-upload-verified',
        ];
        const expectedStage = stages[record.steps.length - 1]!;

        if (bad.state.stage !== expectedStage) {
          return fail(
            'fail-stage-advanced',
            `seed ${ctx.seed} ${record.label}: stage=${bad.state.stage} expected=${expectedStage} reason=${run.reason ?? '(none)'}`,
          );
        }
      }

      ctx.recorder.event('sup:market-access-tiers', {
        seed: ctx.seed,
        rows: 5,
        failClosed: failRecords.length,
        livePurchaseSimClaim: 'rejected',
      });
      return { ok: true };
    },
  },
];
