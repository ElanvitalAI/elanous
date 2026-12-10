// OP-SENDERS-REROUTE — organ mode keeps only crown, pass senders, or stale-steward first-class mail at OP and routes others to COS with door-tier (lost 0)
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COS-DOOR-ORGAN-DIRECTOR-ONLY',
    title: "organ mode keeps only crown, pass senders, or stale-steward first-class mail at OP and routes others to COS with door-tier (lost 0)",
    async run(ctx) {
      ctx.recorder.event('scaffold', { scene: ctx.scenarioId });
      return { ok: false, diff: "scaffold: scene not implemented", reason: "scaffold: scene not implemented" };
    },
  },
];
