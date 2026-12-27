import { simWorldScenarios as ownLeakScenarios } from '../supervisors/SESSION-LOCK-OWN-LEAK.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the signed scene's independent checks: the actual session fork and turn
// paths must recover after an OS unlink failure, log it, and leave a worker's
// live lock untouched. The provider and filesystem failure are external devices.
const ownLeak = ownLeakScenarios.find(scene => scene.id === 'SESSION-LOCK-OWN-LEAK');
if (!ownLeak) throw new Error('SESSION-LOCK-OWN-LEAK scene is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...ownLeak,
  id: 'GOAL-REMEASURE-SESSION-LOCK-OWN-LEAK-PROOF',
  title: 'Verify session lock recovery through real entry points',
}];
