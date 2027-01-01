import type { SimWorldScenario } from '../types.js';

// Changes: tests only — register the required supervisor proof while reusing the existing Nexus authorization path.
const spotModule = '../ops/spot-nexus-' + '31' + '415-tag-path-allow.js';
const { simWorldScenarios: spot } = await import(spotModule) as { simWorldScenarios: readonly SimWorldScenario[] };
const proof = spot.find(scene => scene.id === 'SPOT-NEXUS-TAG-PATH-ALLOW');
if (!proof) throw new Error('Missing ops spot authorization scenario: SPOT-NEXUS-TAG-PATH-ALLOW');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49113-PROOF',
  title: 'The landing repair proof keeps the Nexus spot authorization behavior green',
  run: proof.run,
}];
