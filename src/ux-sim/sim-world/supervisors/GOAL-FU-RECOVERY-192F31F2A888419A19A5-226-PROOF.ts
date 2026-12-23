import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-192F31F2A888419A19A5-226-PROOF',
  title: 'Rail callers dispatch labeled rail.now graph events and empty labels leave named refusals',
  async run(ctx) {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF',
      seed: ctx.seed,
      engine: ctx.engine,
      stateRoot: ctx.universeRoot,
      runId: 'goal-fu-recovery-192f31f2a888419a19a5-226-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    const row = result.scenarios[0];
    ctx.recorder.event('fu-recovery-192f31f2a888419a19a5-226', {
      ok: result.ok,
      verdict: row?.verdict ?? null,
      diff: row?.diffFirstLine ?? null,
    });
    return result.ok && result.scenarios.length === 1 && row?.verdict === 'pass'
      ? { ok: true }
      : { ok: false, diff: row?.diffFirstLine ?? 'supervisors/GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF failed' };
  },
}];
