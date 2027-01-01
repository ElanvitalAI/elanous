import { simWorldScenarios as existing } from './six-ways-bots-in-a-room-take-sides.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...existing[0]!,
  id: 'SIX-WAYS-BOTS-IN-A-ROOM-TAKE-SIDES-REST-OPEN',
}];
