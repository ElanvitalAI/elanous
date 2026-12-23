// Thin entry for HOST-ROOM-HEALS — delegates to supervisors/GOAL-HOST-ROOM-HEALS-PROOF which already walks C1, E1, and U1 on main.
import { simWorldScenarios as proofScenarios } from './GOAL-HOST-ROOM-HEALS-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'HOST-ROOM-HEALS';
const base = proofScenarios.find((s) => s.id === 'GOAL-HOST-ROOM-HEALS-PROOF');
if (!base) throw new Error('GOAL-HOST-ROOM-HEALS-PROOF scenario not found');
export const simWorldScenarios: readonly SimWorldScenario[] = [{ ...base, id: ID }];
