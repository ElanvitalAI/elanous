import { proveFleetPlacesByDspLine } from '../fleet/FLEET-PLACES-BY-THE-DSP-LINE.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-58525-PROOF',
  title: 'DSP writes the line and the fleet places it, including stale and refusal boundaries',
  run: proveFleetPlacesByDspLine,
}];
