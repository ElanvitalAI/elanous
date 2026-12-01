// SIM-WORLD supervisors · SURFACE-ONE-READ-MODEL (0.4.7 P1 · OP/claude)
// Proves 1 Nexus actor read model renders identical state across 4 surfaces (els-sidebar, fed-board, PWA, TG /status)
// across all 5 explicit presence transitions (idle -> working -> waiting-human -> blocked -> stopped)
// with 0 heuristic status markers ("«!»" / "[!]") across 5 seeds.
import {
  ACTOR_PRESENCE_STATES,
  createNexusActorReadModel,
  verifyFourSurfaceParity,
} from '../../../nexus/actor-read-model.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneSurfaceOneReadModel(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  let clockMs = Date.parse('2026-12-01T15:00:00.000Z') + seed * 60_000;
  const model = createNexusActorReadModel({ now: () => new Date(clockMs) });
  const actorId = `HAND-SIM-${seed}`;
  let transitionsVerified = 0;

  for (const presence of ACTOR_PRESENCE_STATES) {
    clockMs += 5_000;
    model.setState(actorId, {
      presence,
      currentCell: presence === 'working' || presence === 'blocked' ? `CELL-S${seed}` : null,
      waitingHumanCount: presence === 'waiting-human' ? seed : 0,
      kpi: { label: 'lands_h', value: seed + 1, unit: '/h' },
      blockedReason: presence === 'blocked' ? `block-s${seed}` : null,
    });
    const parity = verifyFourSurfaceParity(model.snapshot());
    if (!parity.ok || parity.heuristicMarkerCount !== 0) {
      return fail('surface-parity-failed', `presence=${presence} ${JSON.stringify(parity)}`);
    }
    transitionsVerified += 1;
  }

  ctx.recorder.event('sup:surface-one-read-model', {
    seed,
    engine: ctx.engine,
    actorId,
    transitionsVerified,
    finalRevision: model.snapshot().revision,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SURFACE-ONE-READ-MODEL',
    title: 'SURFACE-ONE-READ-MODEL: 1 Nexus state change renders identically on els-sidebar, fed-board, PWA, and TG /status with 0 heuristic markers across 5 seeds',
    run: sceneSurfaceOneReadModel,
  },
];
