// WEB-SCREEN-BUILT-ONCE — The web screen is built once per build and handed out with file hashes; a server that shows no screen skips it
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEB-SCREEN-BUILT-ONCE',
    title: "The web screen is built once per build and handed out with file hashes; a server that shows no screen skips it",
    async run(ctx) {
      ctx.recorder.event('scaffold', { scene: ctx.scenarioId });
      // Expected red reason: "scaffold: scene not implemented"
      return simWorldFailure("scaffold: scene not implemented", "scaffold: scene not implemented");
    },
  },
];
