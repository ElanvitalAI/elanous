import { simWorldScenarios as backupScenes } from '../ops/hq-backup-chain-edge-harden.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...backupScenes[0],
  id: 'GOAL-HQ-BACKUP-CHAIN-EDGE-HARDEN-PROOF',
  title: 'HQ backup chain edge proof',
}];
