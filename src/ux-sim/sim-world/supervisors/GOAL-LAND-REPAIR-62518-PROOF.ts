import { simWorldScenarios as predecessor } from './host-roles-one-source-rest-remaining-rest-remaining-rest-c1-rest-remaining-rest-predecessor-scope.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62518-PROOF',
  title: 'Host role authority and migration survive the landing repair',
  run: ctx => predecessor[0]!.run(ctx),
}];
