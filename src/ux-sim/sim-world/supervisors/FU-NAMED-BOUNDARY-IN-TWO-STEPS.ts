import { simWorldScenarios as source } from './A-NAMED-BOUNDARY-IS-NEVER-EMPTIED.js';
import type { SimWorldScenario } from '../types.js';

// The follow-up contract names this scene; retain the original scene and all its checks.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...source[0]!,
  id: 'FU-NAMED-BOUNDARY-IN-TWO-STEPS',
  title: 'A named boundary survives two rewrites',
}];
