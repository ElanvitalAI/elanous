// The remaining contract uses the same real shipping and salvage entry points as the delivered scene.
import { simWorldScenarios as delivered } from './fu-edge-fleet-pr-open-ready.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...delivered[0]!,
  id: 'FU-EDGE-FLEET-PR-OPEN-READY-REST-REMAINING',
  title: 'Real HQ shipping reads GREEN and missing pregate evidence',
}];
