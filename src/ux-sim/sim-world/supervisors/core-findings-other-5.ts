import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as preserved } from './core-findings-other-5-rest-e1.js';
import { simWorldScenarios as liaisonEvent } from './core-findings-other-5-rest-u1.js';
import { checkOriginalReceipt } from './core-findings-other-5-receipt.js';
import { checkMainLineage } from './core-findings-other-5-lineage.js';
import { checkHoldExpiry } from './core-findings-other-5-hold.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-OTHER-5',
  title: 'Original-head liaison receipt and train manager decisions',
  async run(ctx) {
    const walks: ReadonlyArray<readonly [string, (ctx: SimWorldScenarioContext) => Promise<{ ok: true } | { ok: false; diff: string; reason?: string }>]> = [
      ['preserved', preserved[0]!.run], ['liaison-event', liaisonEvent[0]!.run],
      ['lineage', checkMainLineage], ['hold', checkHoldExpiry], ['original-receipt', checkOriginalReceipt],
    ];
    for (const [name, run] of walks) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await run({ ...ctx, universeRoot });
      if (!result.ok) return simWorldFailure(`${name}: ${result.diff}`, result.reason);
    }
    return { ok: true };
  },
}];
