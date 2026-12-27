import { simWorldScenarios as lifecycle } from './GREEN-SPOT-BACKOFF-THROUGH-THE-LIFECYCLE.js';
import type { SimWorldScenario } from '../types.js';

// Keep the finding tied to the existing lifecycle contract, including its clean-return control.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...lifecycle[0]!,
  id: 'CORE-FINDINGS-PR-51612',
  title: 'Spot lifecycle records and expires first-work backoff',
}];
