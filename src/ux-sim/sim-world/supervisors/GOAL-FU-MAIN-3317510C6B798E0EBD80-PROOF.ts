import { simWorldScenarios as recoveryScenarios } from '../ops/fu-recovery-0cc46467bce1c4e24b0e-28.js';
import type { SimWorldScenario } from '../types.js';

const recovery = recoveryScenarios.find(scene => scene.id === 'FU-RECOVERY-0CC46467BCE1C4E24B0E-28');
if (!recovery) throw new Error('Missing recovery regression');
export const simWorldScenarios: readonly SimWorldScenario[] = [{ ...recovery, id: 'GOAL-FU-MAIN-3317510C6B798E0EBD80-PROOF' }];
