import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { proveFailStruct801 } from '../ops/fail-struct-d52c0999ddad6af350c1-801.js';
import { simWorldScenarios as audit } from './heal-fix-auditor-organ-guardian-ineffective-kpi-2612292317.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63461-PROOF',
  title: 'HEAL yields saturated intake without delaying uncongested recovery',
  async run(ctx) {
    const saturatedRoot = join(ctx.universeRoot, 'saturated');
    const recoveryRoot = join(ctx.universeRoot, 'recovery');
    mkdirSync(saturatedRoot, { recursive: true });
    mkdirSync(recoveryRoot, { recursive: true });
    const saturation = await audit[0]!.run({ ...ctx, universeRoot: saturatedRoot });
    if (!saturation.ok) return saturation;
    try {
      await proveFailStruct801(recoveryRoot, false);
      return simWorldFailure('disabled repair unexpectedly succeeded');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('the remeasure must see the repaired native modules'))
        return simWorldFailure(String(error), 'uncongested retries must reach the failed remeasurement');
    }
    return { ok: true };
  },
}];
