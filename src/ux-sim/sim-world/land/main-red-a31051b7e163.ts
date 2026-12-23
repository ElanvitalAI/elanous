import { simWorldScenarios as recoveryScenes } from '../ops/fu-recovery-caa8a650bdc218c8a061-92.js';
import type { SimWorldScenario } from '../types.js';

const recovery = recoveryScenes.find(scene => scene.id === 'FU-RECOVERY-CAA8A650BDC218C8A061-92');
if (!recovery) throw new Error('Missing main RED recovery scene');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-A31051B7E163',
  title: 'Main RED is reported and cleared after recovery',
  run: ctx => recovery.run(ctx),
}];
