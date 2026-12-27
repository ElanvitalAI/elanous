import { simWorldScenarios as source } from './heal-fix-host-check-of-spot-gcp-12231739-4e9490f3-2612270032.js';
import type { SimWorldScenario } from '../types.js';

// PR #59666's original retry-boundary scene is already present and extended on main.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...source[0]!,
  id: 'REBUILD-PR-59666-PROOF',
}];
