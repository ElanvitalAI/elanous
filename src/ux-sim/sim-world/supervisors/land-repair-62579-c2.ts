import { simWorldScenarios as roomDiskScenes } from './land-62579-room-disk-rest.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-62579-C2',
  title: 'The repaired room-disk conflict scene passes',
  async run(ctx) {
    const roomDisk = roomDiskScenes.find(scene => scene.id === 'LAND-62579-ROOM-DISK-REST');
    if (!roomDisk) return simWorldFailure('missing LAND-62579-ROOM-DISK-REST scene');
    return roomDisk.run(ctx);
  },
}];
