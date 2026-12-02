// SIM-WORLD supervisors · SIM-BUS-REPLAY (0.4.9 P1):
// Verifies 3-engine (legacy · graph · bus-replay) parity on the de-identified MK 4x misrouting
// bus fixture: RED before guard+card, GREEN with 0 misroutes and 4 redirected cells after guard+card.
import { join, resolve } from 'node:path';
import {
  loadBusReplayFixture,
  recordBusWindowToScene,
  replayBusSceneThreeEngines,
} from '../bus-replay.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MK_FIXTURE_PATH = join(REPO, 'src/ux-sim/sim-world/recordings/mk-misroute-4x-bus-scene.json');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runSimBusReplay(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fixture = loadBusReplayFixture(MK_FIXTURE_PATH);

  // Re-record through the time-window recorder to ensure roundtrip idempotency.
  const recorded = recordBusWindowToScene({
    sceneId: `${fixture.sceneId}-S${ctx.seed}`,
    window: fixture.window,
    rawEvents: fixture.events,
  });

  const preGuard = replayBusSceneThreeEngines(recorded, { seed: ctx.seed, guardMode: 'pre-guard' });
  if (!preGuard.parityOk || preGuard.allGreen) {
    return fail('pre-guard-should-reproduce-misroutes', preGuard);
  }

  const guarded = replayBusSceneThreeEngines(recorded, { seed: ctx.seed, guardMode: 'guarded' });
  if (!guarded.parityOk || !guarded.allGreen) {
    return fail('guarded-three-engine-parity-failed', guarded);
  }

  const sample = guarded.results[0]!;
  if (sample.projection.refusedAndRedirectedCells.join(',') !== fixture.expected.guardedRedirected.join(',')) {
    return fail('redirected-cells-mismatch', sample.projection.refusedAndRedirectedCells);
  }
  if (sample.projection.acceptedCells.join(',') !== fixture.expected.guardedAccepted.join(',')) {
    return fail('accepted-cells-mismatch', sample.projection.acceptedCells);
  }

  ctx.recorder.event('sim:bus-replay', {
    seed: ctx.seed,
    engine: ctx.engine,
    threeEngineHash: guarded.canonicalHash,
    preGuardMisroutes: preGuard.results[0]!.projection.misroutedCells.length,
    guardedMisroutes: sample.projection.misroutedCells.length,
    guardedRedirected: sample.projection.refusedAndRedirectedCells.length,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SIM-BUS-REPLAY',
    title: 'SIM-BUS-REPLAY proves 3-engine (legacy/graph/bus-replay) parity on MK 4x misroute fixture across seeds 1-5',
    run: runSimBusReplay,
  },
];
