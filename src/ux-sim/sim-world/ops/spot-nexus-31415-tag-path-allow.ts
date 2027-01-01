import { simWorldScenarios as guardian } from '../guardian/spot-nexus-access.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the real routeRequest matrix with this run's isolated ledger, token and WhoIs device.
const proof = guardian.find(scene => scene.id === 'GOAL-SPOT-NEXUS-HQ-PORT-TAG-PATH-ALLOW-PROOF');
if (!proof) throw new Error('Missing Guardian spot access scenario: GOAL-SPOT-NEXUS-HQ-PORT-TAG-PATH-ALLOW-PROOF');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-NEXUS-TAG-PATH-ALLOW',
  title: 'Nexus restricts WhoIs tag:spot to HQ reads and memory, receipt and mail writes',
  run: proof.run,
}];
