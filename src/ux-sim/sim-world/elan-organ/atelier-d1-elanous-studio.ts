// Both worlds exercise the same Studio server, Nexus boot and Atelier bridge.
import { simWorldScenarios as desktopScenarios } from '../desktop/atelier-d1-elanous-studio.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = desktopScenarios.map(scenario => ({
  ...scenario,
  id: 'ELAN-ORGAN-ATELIER-D1-ELANOUS-STUDIO',
}));
