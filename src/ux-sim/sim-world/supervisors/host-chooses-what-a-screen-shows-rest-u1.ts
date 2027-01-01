// The existing real-device-door scene already exercises U1 and its prior behavior:
// two connected screens receive only their assigned output, and named transfer expires.
import { simWorldScenarios as existingScenes } from './host-chooses-what-a-screen-shows.js';
import type { SimWorldScenario } from '../types.js';

const existing = existingScenes.find((scene) => scene.id === 'HOST-CHOOSES-WHAT-A-SCREEN-SHOWS');
if (!existing) throw new Error('Missing existing host screen routing scene');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-CHOOSES-WHAT-A-SCREEN-SHOWS-REST-U1',
  title: 'Two connected screens show their assigned outputs',
  run: existing.run,
}];
