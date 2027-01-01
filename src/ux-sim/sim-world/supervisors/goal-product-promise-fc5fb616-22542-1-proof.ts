// Exercise the guardian installation proof through the supervisor world.
import { simWorldScenarios as guardian } from '../guardian/promise-kept-install-leaves-no-old-copies.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PRODUCT-PROMISE-FC5FB616-22542-1-PROOF',
  title: 'Installer retains current and previous cache copies',
  run: guardian[0]!.run,
}];
