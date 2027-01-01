// GOAL-FU-MAIN-D8F9F2C24211991EFA00-PROOF — Recovery cells retain their record and retire only after verified closure
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as recovery } from './RECOVERY-CELL-CARRIES-ITS-RECORD.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-D8F9F2C24211991EFA00-PROOF',
    title: "Recovery cells retain their record and retire only after verified closure",
    async run(ctx) {
      const result = await recovery[0]!.run(ctx);
      ctx.recorder.event('recovery.proof', { ok: result.ok });
      return result.ok === true ? { ok: true } : simWorldFailure('recovery scenario failed', JSON.stringify(result));
    },
  },
];
