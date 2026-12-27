import { simWorldScenarios as existing } from '../ops/prl-guest-script-flake.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the real vmProbe entry point with transient readiness, ambiguous execution,
// and exhausted readiness events using the existing isolated Parallels fixture.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PRL-GUEST-SCRIPT-FLAKE-PROOF',
  title: 'Guest readiness recovers before one non-retryable script execution',
  run: ctx => existing[0]!.run(ctx),
}];
