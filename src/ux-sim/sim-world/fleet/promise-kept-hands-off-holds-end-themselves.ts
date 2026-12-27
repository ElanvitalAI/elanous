import { simWorldScenarios as existing } from './hands-off-holds-end-themselves.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-HANDS-OFF-HOLDS-END-THEMSELVES',
  title: 'Ordinary timed holds end when their stated time arrives',
  run: existing[0]!.run,
}];
