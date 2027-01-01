import { simWorldScenarios as workDiskScenes } from './room-reads-the-work-disk.js';
import type { SimWorldScenario } from '../types.js';

// The split-disk proof is shared with the original cell so both entry points
// exercise the same placement and cleanup paths.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...workDiskScenes[0]!,
  id: 'ROOM-READS-THE-WORK-DISK-REST-REMAINING',
}];
