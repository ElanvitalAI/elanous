// Reuse the shipped room scene so the proof exercises the same product boundaries.
import { simWorldScenarios as roomDebate } from '../rooms/six-ways-bots-in-a-room-take-sides.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...roomDebate[0]!,
  id: 'REBUILD-PR-64295-PROOF',
  title: 'Two bots debate in a room, with stop and participant limits',
}];
