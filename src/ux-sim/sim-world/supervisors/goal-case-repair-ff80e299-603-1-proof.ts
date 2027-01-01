import { simWorldScenarios as canaryEvidence } from '../ops/fail-struct-ff80e299e95fedb61554-603.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the existing scene: it runs the real supervisor and director-catch, checks the
// failed probes and install identity, and preserves pending and decided-open behavior.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-FF80E299-603-1-PROOF',
  title: 'Canary findings carry actual failed probe diagnostics',
  run: ctx => canaryEvidence[0]!.run(ctx),
}];
