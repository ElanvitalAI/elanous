import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-F4B00A0F49D045828A12-1904-PROOF',
  title: 'Review escalates a judge shortage only for outstanding eligible fleet evidence',
  async run(ctx) {
    const result = await runSimWorlds({
      worldId: 'ops',
      only: 'FU-RECOVERY-F4B00A0F49D045828A12-21',
      seed: ctx.seed,
      engine: ctx.engine,
      stateRoot: ctx.universeRoot,
      runId: 'goal-fu-recovery-f4b00a0f49d045828a12-1904-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    const row = result.scenarios[0];
    ctx.recorder.event('fu-recovery-f4b00a0f49d045828a12-1904', {
      ok: result.ok,
      verdict: row?.verdict ?? null,
      diff: row?.diffFirstLine ?? null,
    });
    return result.ok && result.scenarios.length === 1 && row?.verdict === 'pass'
      ? { ok: true }
      : { ok: false, diff: row?.diffFirstLine ?? 'ops/FU-RECOVERY-F4B00A0F49D045828A12-21 failed' };
  },
}];
