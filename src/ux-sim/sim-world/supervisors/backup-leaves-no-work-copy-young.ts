import { simWorldScenarios as cleanup } from './backup-leaves-no-work-copy.js';
import type { SimWorldScenario } from '../types.js';

// The shared real-backup fixture independently checks that the young copy remains.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...cleanup[0]!,
  id: 'BACKUP-LEAVES-NO-WORK-COPY-YOUNG',
  title: 'Backup preserves young work copies',
}];
