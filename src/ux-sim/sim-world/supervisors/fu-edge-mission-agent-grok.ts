// Reuse the existing independently checked entry-to-artifact scenario under the
// cell's required evidence name, so its original checks cannot drift apart.
import { simWorldScenarios as original } from './core-findings-other-6.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...original[0]!,
  id: 'FU-EDGE-MISSION-AGENT-GROK',
}];
