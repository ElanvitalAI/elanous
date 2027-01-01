// The existing canary scene exercises the real placement doors and expiry boundary.
import { simWorldScenarios as existing } from './canary-host-takes-no-tests-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-HOST-TAKES-NO-TESTS-REST-OPEN-REST-REMAINING',
  title: 'Canary placement respects hold expiry',
  run: existing[0]!.run,
}];
