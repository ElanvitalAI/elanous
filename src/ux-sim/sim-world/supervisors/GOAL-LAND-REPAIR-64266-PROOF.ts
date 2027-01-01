import { simWorldScenarios as fleetScenes } from '../fleet/six-ways-see-who-says-what-rest-open.js';
import type { SimWorldScenario } from '../types.js';

// Run the real dispatch, member stream and chat rendering contract, with external members simulated.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64266-PROOF',
  title: 'Member progress keeps its identity through the credit-stop road',
  run: ctx => fleetScenes[0]!.run(ctx),
}];
