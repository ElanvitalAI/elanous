import { simWorldScenarios as fleet } from '../fleet/fleet-same-failure-one-case.js';

export const simWorldScenarios = fleet.map(scenario => ({ ...scenario, id: 'REBUILD-PR-59699-PROOF' }));
