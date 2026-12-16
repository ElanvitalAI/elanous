// DSP-ANSWER-ASKING-HANDS — DSP answers hands that pulled empty as idle and hints them a coordinator cell
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DSP-ANSWER-ASKING-HANDS',
    title: "DSP answers hands that pulled empty as idle and hints them a coordinator cell",
    async run(ctx) {
      ctx.recorder.event('scaffold', { scene: ctx.scenarioId });
      // Expected red reason: "scaffold: scene not implemented"
      return simWorldFailure("scaffold: scene not implemented", "scaffold: scene not implemented");
    },
  },
];
