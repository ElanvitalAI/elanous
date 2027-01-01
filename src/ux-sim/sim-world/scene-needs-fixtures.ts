// Scenes of scene-needs.test.ts's temporary pack (in no built-in pack).
import type { SimWorldScenario } from './types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'NEEDS', title: 'declares its need; when it runs it is red', async run() { return { ok: false, diff: 'wrong total' }; } },
  { id: 'SAYS-IT', title: 'says the words without declaring the need', async run() { return { ok: false, diff: 'not measured here: needs a database' }; } },
  { id: 'THROWS-IT', title: 'throws the words without declaring the need', async run() { throw new Error('not measured here: needs a database'); } },
  { id: 'NO-ANSWER', title: 'fails because no database answers', async run() { throw new Error('Failed to connect to 127.0.0.1:5432'); } },
];
