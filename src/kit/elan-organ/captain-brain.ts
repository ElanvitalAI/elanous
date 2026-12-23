import type { BrainCandidate, BrainChoice } from '../brain-door/door.js';
import type { BrainDoor } from '../brain-door/live.js';
import { doorTextTurn } from '../brain-door/text-turn.js';

/** Execute only the profile's candidates, letting the shared door select and learn from every attempt. */
export const captainBrainTurn = (
  door: Pick<BrainDoor, 'ask' | 'report'>,
  candidates: readonly BrainCandidate[],
  consumer: string,
  execute: (choice: Extract<BrainChoice, { ok: true }>) => Promise<{ text: string; model: string }>,
  role = 'decompose',
): Promise<{ text: string; model: string; tried: string[] }> => doorTextTurn(door, { role, candidates }, consumer, execute, 'captain brain unavailable');
