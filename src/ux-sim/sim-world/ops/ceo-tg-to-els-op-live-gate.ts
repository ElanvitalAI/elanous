// CEO-TG-TO-ELS-OP-LIVE-3 — Gate verifies synthetic round trip (CEO-TG-ELS-OP-1) and inactive-channel failure receipts
// (CEO-TG-ELS-OP-2, CEO-TG-ELS-OP-3) across seeds on the real createCeoChannel door.
import { simWorldScenarios as opLiveScenarios } from './ceo-tg-to-els-op-live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGateScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const results: Array<{ id: string; ok: boolean; reason?: string; diff?: string }> = [];
  for (const scenario of opLiveScenarios) {
    const out = await scenario.run(ctx);
    results.push({ id: scenario.id, ...out });
    if (!out.ok) {
      return {
        ok: false,
        reason: `${scenario.id}: ${out.reason}`,
        diff: out.diff,
      };
    }
  }
  ctx.recorder.event('ops.ceo-tg-to-els-op-live.gate', {
    seed: ctx.seed,
    engine: ctx.engine,
    verifiedIds: results.map((r) => r.id),
  });
  ctx.recorder.event('simkit.metric', {
    name: 'ceo_tg_to_els_op_live_gate_verified',
    value: results.length,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CEO-TG-TO-ELS-OP-LIVE-OPS',
    title: 'Gate verifies synthetic round trip and inactive failure',
    run: runGateScenario,
  },
];
