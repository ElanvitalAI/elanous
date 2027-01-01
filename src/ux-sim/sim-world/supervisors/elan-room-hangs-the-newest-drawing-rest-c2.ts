// Run the real device-door and drawing lifecycle already exercised by the television scene.
import { simWorldScenarios as galleryScenes } from './TV-IDLE-HANGS-THE-DRAWINGS.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ROOM-HANGS-THE-NEWEST-DRAWING-REST-C2',
  title: 'A taken-down drawing leaves its frame at the next room list',
  run: galleryScenes[0]!.run,
}];
