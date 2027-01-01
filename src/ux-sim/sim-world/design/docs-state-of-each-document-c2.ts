// Reuse the existing real-route scene for the contract's individual reference.
import { simWorldScenarios as shared } from './docs-state-of-each-document-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...shared[0]!,
  id: 'DOCS-STATE-OF-EACH-DOCUMENT-C2',
}];
