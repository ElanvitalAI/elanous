// The release-world entry uses the same isolated cut proof as supervisors.
import { simWorldScenarios as proof } from '../supervisors/goal-land-repair-66541-proof.js';

export const simWorldScenarios = proof.map(scenario => ({ ...scenario, id: 'CUT-COMMAND-RUN-FOR-REAL-FU' }));
