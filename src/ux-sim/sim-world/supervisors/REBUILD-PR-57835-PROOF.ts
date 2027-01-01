// REBUILD-PR-57835-PROOF — the contract-addressable supervisor scene.
import { simWorldScenarios as incidentRoutes } from './incident-self-owner-route.js';
import type { SimWorldScenario } from '../types.js';

const route = incidentRoutes.find(scene => scene.id === 'SUPERVISOR-INCIDENT-SELF-OWNER-ROUTE');
if (!route) throw new Error('SUPERVISOR-INCIDENT-SELF-OWNER-ROUTE scenario is not registered');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...route,
  id: 'REBUILD-PR-57835-PROOF',
  title: 'Guardian self-owned incidents route to ledger bells rather than self-mail',
}];
