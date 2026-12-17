// RELEASE-REHEARSAL-OPENS — the release world name of the rehearsal-door proof (same run as the supervisors scene).
import type { SimWorldScenario } from '../types.js';
import { rehearsalOpensProof } from '../supervisors/GOAL-RELEASE-REHEARSAL-OPENS-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-REHEARSAL-OPENS',
  title: 'The rehearsal door opens each due step on a checkout it owns and counts no-checkout or skipped as late',
  run: ({ universeRoot, recorder }) => rehearsalOpensProof(universeRoot, recorder),
}];
