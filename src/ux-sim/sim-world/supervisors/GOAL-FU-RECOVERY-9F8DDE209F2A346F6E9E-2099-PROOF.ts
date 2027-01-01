import { simWorldScenarios as elasticFleetScenarios } from './GOAL-REVIEW-LEAD-ELASTIC-FLEET-PROOF.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the live regression, not a canned GREEN: it drives the real review-loop
// tick whose historical bug minted "REVIEW fleet unavailable for device-SKYDIVE"
// into the repair inbox (failure-inbox row 9F8DDE209F2A346F6E9E-2099). The fix
// (c2f3b6e4, PR #52603) keeps device evidence in the judge tick's deviceTopics
// instead of the fleet capacity path; this named scene pins that contract.
const recovery = elasticFleetScenarios.find(s => s.id === 'GOAL-REVIEW-LEAD-ELASTIC-FLEET-PROOF');
if (!recovery) throw new Error('Missing elastic-fleet device-evidence regression');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...recovery,
  id: 'GOAL-FU-RECOVERY-9F8DDE209F2A346F6E9E-2099-PROOF',
}];
