import { simWorldScenarios as loudRoom } from '../desktop/live-eyes-loud-room.js';
import type { SimWorldScenario } from '../types.js';

// Exercise the actual card and talk controller, including a held utterance followed by open-room speech.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64398-PROOF',
  title: 'Changing microphone mode separates the held utterance from room conversation',
  run: (ctx) => loudRoom[0]!.run(ctx),
}];
