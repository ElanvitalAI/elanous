// Exercise the PR's real canary placement scenario on the landing base.
import { simWorldScenarios as canaryScenarios } from './canary-host-takes-no-tests-rest-remaining-rest-remaining-rest-u1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62458-PROOF',
  title: 'A held canary is refused by placement while its peer remains available',
  run: ctx => canaryScenarios[0]!.run(ctx),
}];
