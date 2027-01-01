// GOAL-FU-MAIN-E5BC154EC4FBD1E3201D-PROOF — Prove FU-MAIN-E5BC154EC4FBD1E3201D (#55537)
// Drives the real fleet salvage-push scene (salvagePushScene) under synthetic dispatched-universe
// env vars (ELANOUS_UNIVERSE_HEAD_SHA) and verifies all four synthetic capsule exit outcomes
// against independent literal expectations, including TOOLCAP + failed-push-handoff -> endState: 'budget'.
import { salvagePushScene } from '../fleet/child-harness-salvage-push.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

interface SalvageSeedEvent {
  readonly seedId?: string;
  readonly axis?: string;
  readonly outcome?: string;
  readonly endState?: string | null;
  readonly remoteTip?: boolean;
  readonly drafts?: readonly unknown[];
  readonly worktreeExists?: boolean;
}

const EXPECTED_SEED_OUTCOMES: readonly SalvageSeedEvent[] = [
  { axis: 'DONE-NEEDS-ARTIFACT', outcome: 'push-success', endState: 'done', remoteTip: true, worktreeExists: false },
  { axis: 'TOOLCAP', outcome: 'push-success', endState: 'budget', remoteTip: true, worktreeExists: true },
  { axis: 'DONE-NEEDS-ARTIFACT', outcome: 'failed-push-handoff', endState: 'blocked', remoteTip: false, worktreeExists: true },
  { axis: 'TOOLCAP', outcome: 'failed-push-handoff', endState: 'budget', remoteTip: false, worktreeExists: true },
];

export async function runGoalFuMainE5bc154ec4fbd1e3201dProof(ctx: SimWorldScenarioContext) {
  const prevHeadSha = process.env.ELANOUS_UNIVERSE_HEAD_SHA;
  const prevPatchHash = process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  const events: SalvageSeedEvent[] = [];

  // Simulate running inside a dispatched capsule whose universe SHA does not exist in the synthetic repo.
  process.env.ELANOUS_UNIVERSE_HEAD_SHA = 'deadbeef'.repeat(5);
  delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;

  try {
    const result = await salvagePushScene.run({
      ...ctx,
      device: () => { throw new Error('Unexpected device request'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: {
        ...ctx.recorder,
        event(kind, data) {
          ctx.recorder.event(kind, data);
          if (kind === 'salvage.seed-result' && data && typeof data === 'object') {
            events.push(data as SalvageSeedEvent);
          }
        },
      },
    });

    if (!result || result.ok !== true) {
      return simWorldFailure(
        result && 'diff' in result ? result.diff : JSON.stringify(result),
        result && 'reason' in result ? result.reason : 'salvagePushScene did not pass',
      );
    }

    for (const expected of EXPECTED_SEED_OUTCOMES) {
      const match = events.find((ev) =>
        ev.axis === expected.axis
        && ev.outcome === expected.outcome
        && ev.endState === expected.endState
        && ev.remoteTip === expected.remoteTip
        && ev.worktreeExists === expected.worktreeExists
        && (expected.remoteTip || (Array.isArray(ev.drafts) && ev.drafts.length === 0)));
      if (!match) {
        return simWorldFailure(
          `missing expected salvage.seed-result for ${expected.axis}/${expected.outcome}: expected=${JSON.stringify(expected)}, got=${JSON.stringify(events)}`,
          `missing expected salvage.seed-result for ${expected.axis}/${expected.outcome}`,
        );
      }
    }

    ctx.recorder.event('fu-main-e5bc154ec4fbd1e3201d.verified', {
      seedsVerified: EXPECTED_SEED_OUTCOMES.length,
      clearedEnvOverride: true,
    });
    ctx.recorder.event('simkit.metric', {
      tasks: EXPECTED_SEED_OUTCOMES.length,
      completed: EXPECTED_SEED_OUTCOMES.length,
      hints: 0,
    });
    return { ok: true as const };
  } finally {
    if (prevHeadSha === undefined) delete process.env.ELANOUS_UNIVERSE_HEAD_SHA;
    else process.env.ELANOUS_UNIVERSE_HEAD_SHA = prevHeadSha;
    if (prevPatchHash === undefined) delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;
    else process.env.ELANOUS_UNIVERSE_PATCH_HASH = prevPatchHash;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-E5BC154EC4FBD1E3201D-PROOF',
    title: 'Synthetic capsule exits cover push and handoff and clear salvage env overrides',
    run: runGoalFuMainE5bc154ec4fbd1e3201dProof,
  },
];
