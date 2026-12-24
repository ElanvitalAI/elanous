import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as kpi } from './GOAL-IMMUNE-SELF-HEAL-RATE-KPI-PROOF.js';
import { simWorldScenarios as watch } from './IMMUNE-WATCH-VITALS-7-LIVE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-SELF-HEAL-VERIFIED-RECOVERY',
  title: 'Verified autonomous closure rate and immune recovery',
  engines: ['graph'],
  async run(ctx) {
    try {
      const metric = await kpi[0]!.run(ctx);
      if (!metric.ok) return simWorldFailure('Self-heal KPI failed', JSON.stringify(metric));
      const universeRoot = join(ctx.universeRoot, 'immune');
      mkdirSync(universeRoot, { recursive: true });
      const recovery = await watch[0]!.run({ ...ctx, universeRoot });
      if (!recovery.ok) return simWorldFailure('Immune recovery failed', JSON.stringify(recovery));
      return { ok: true };
    } catch (error) {
      return simWorldFailure('Self-heal proof failed', String(error));
    }
  },
}];
