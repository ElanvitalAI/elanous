// DOCTOR-MISSES-HQ-SSH-TIMEOUT-CAUSE (cell contract · sim-world scene):
// When the HQ is overloaded (host_load_per_cpu red) and the land door refuses with infra errors (pregate ssh
// ETIMEDOUT · infra_retry — the ledger's `refused cls:infra` rows and the capacity desk's refusal purpose), the
// doctor must name the cause hq-overload-infra and its owner GUARDIAN — not park the diagnosis on
// land-park-review-hold. 12-28 live: HQ host load 34~50 (ratio 1.6) for hours, lands 8/h vs target 50, while
// decide() ran its stage order [main, supply, impl, test, review, land, judge, resources] and picked
// land-park-review-hold every tick because resources is the LAST stage in the order.
import { decide, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const config = loadDoctor();
const at = Date.parse('2026-12-28T08:00:00Z');
const scene = 'BOTTLENECK-DOCTOR-HQ-OVERLOAD-INFRA';

/** Facts literal injection — the same pattern as bottleneck-doctor-real-bottleneck.ts eventFacts(). */
function eventFacts(metrics: Facts['metrics'], refusalPurpose?: string): Facts {
  return {
    at, metrics, throughputAt: new Date(at).toISOString(), overloadedHosts: ['hq'],
    ...(refusalPurpose ? { refusalPurpose } : {}),
    risk: { at: new Date(at).toISOString(), schema: config.risk.schema, phase: 'doctor', sources: {} },
  };
}

function check(ctx: SimWorldScenarioContext, actual: Record<string, unknown>, expected: Record<string, unknown>): SimWorldScenarioOutcome {
  ctx.recorder.event('hq-overload-infra-diagnosis', actual);
  return JSON.stringify(actual) === JSON.stringify(expected)
    ? { ok: true }
    : { ok: false, reason: 'The doctor did not name the HQ overload cause', diff: JSON.stringify({ actual, expected }) };
}

// The RED world: HQ host load red (1.6 > 1) · land refusals mostly infra (6/8) · refusal purpose hq-ssh ETIMEDOUT ·
// no capacity streak (the gate desk's capacity path is not the one refusing) · lands 8/h vs target 50 (land red) ·
// upstream NOT supplied (green_receipts_per_hour 2 < 0.4 × 50 = 20) so the land stage's skip list never engages.
const hqOverloadMetrics: Facts['metrics'] = {
  host_load_per_cpu: 1.6, hq_load_per_cpu: 1.6, infra_red_ratio: 0.75, lands_per_hour: 8, 'target:lands_per_hour': 50,
  greens_per_hour: 2, 'target:greens_per_hour': 10,
  green_receipts_per_hour: 2, land_queue_depth: 0, train_stall_min: 0, train_since_landed_min: 5,
  review_held_prs: 0, review_train_waiting: 0, review_waiting: 0, review_tick_health: 0,
  review_tick_gap_min: 2, review_backoff_sec: 0, review_production_zero: 0,
  idle_with_work: 0, stalled_hands: 0, ready_to_claim_per_hour: 2, claim_requests_unanswered: 0,
  main_red_not_car: 0, pregate_waiting: 0, green_outside_queue: 0, test_run_oldest_wait: 0, test_run_queued: 0,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: scene,
    title: 'HQ overload with infra refusals names hq-overload-infra, not land-park-review-hold',
    async run(ctx) {
      const facts = eventFacts(hqOverloadMetrics, 'hq-ssh:ETIMEDOUT');
      const selection = decide(facts, config.policy, config.risk, config.targets, config.owners);
      const cause = selection.candidates[0]?.cause_key ?? null;
      return check(ctx, { cause, owner: selection.candidates[0]?.owner ?? null }, { cause: 'hq-overload-infra', owner: 'GUARDIAN' });
    },
  },
  {
    id: `${scene}-REPAIR-OFF`,
    title: 'With the repair disabled the pre-repair behavior returns (the RED baseline the cell contract names)',
    async run(ctx) {
      const facts = eventFacts(hqOverloadMetrics, 'hq-ssh:ETIMEDOUT');
      const policy = { ...config.policy, hq_overload_infra: { ...config.policy.hq_overload_infra!, enabled: false } };
      const selection = decide(facts, policy, config.risk, config.targets, config.owners);
      const cause = selection.candidates[0]?.cause_key ?? null;
      return check(ctx, { cause }, { cause: 'lands_per_hour' });
    },
  },
];
