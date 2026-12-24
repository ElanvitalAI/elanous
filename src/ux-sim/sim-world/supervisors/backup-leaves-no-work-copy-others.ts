import { simWorldScenarios as cleanup } from './backup-leaves-no-work-copy.js';
import type { SimWorldScenario } from '../types.js';

// The shared real-backup fixture independently checks the unrelated directory,
// the symlink itself, and the contents of its external target.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...cleanup[0]!,
  id: 'BACKUP-LEAVES-NO-WORK-COPY-OTHERS',
  title: 'Backup preserves unrelated directories and external links',
}];
