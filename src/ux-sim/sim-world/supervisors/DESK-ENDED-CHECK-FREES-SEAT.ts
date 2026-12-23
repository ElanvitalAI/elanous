import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESK-ENDED-CHECK-FREES-SEAT',
  title: 'A check its server calls ended frees its seat in the same pass without waiting for the result',
  async run(ctx) {
    const result = await runSimWorlds({
      worldId: 'gate-host',
      only: 'DESK-REFILLS-AFTER-COLLECT',
      seed: ctx.seed,
      engine: ctx.engine,
      stateRoot: ctx.universeRoot,
      runId: 'desk-ended-check-frees-seat',
      expectBaseFile: null,
      isolate: 'inline',
    });
    const row = result.scenarios[0];
    ctx.recorder.event('desk-ended-check-frees-seat', {
      ok: result.ok,
      verdict: row?.verdict ?? null,
      diff: row?.diffFirstLine ?? null,
    });
    return result.ok && result.scenarios.length === 1 && row?.verdict === 'pass'
      ? { ok: true }
      : { ok: false, diff: row?.diffFirstLine ?? 'gate-host/DESK-REFILLS-AFTER-COLLECT failed' };
  },
}];
