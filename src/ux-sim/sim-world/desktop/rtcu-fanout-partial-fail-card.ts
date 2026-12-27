import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as liveScenarios } from './rtcu-fanout-one-sentence-live.js';

// Reuse the production CLI and synthetic HTTP boundary proof, forcing the
// device-failure branch for every seed rather than substituting a shadow path.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-DESKTOP-FANOUT-PARTIAL-FAIL-CARD',
  title: 'One unreachable device leaves one successful result and one failure receipt',
  run(ctx) {
    return liveScenarios[0]!.run({ ...ctx, seed: 2 });
  },
}];
