import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

export const ID = 'GREEN-ONE-CELL-ON-RECORD';

const run = withSceneProofs(async ({ example, green, want, rows }) => {
  const one = await green('heard', { heard: true });
  want('the resident listener meets no error', one.errors.length === 0, one.errors);
  const gap = await green('heard-gap', { heard: true, readers: [rows({ E1: 'edge' }), rows()] });
  want('the gap stands at the cell and no cell is made of it', !gap.added.length && gap.holes.length === 1, gap);
  const held = await example('heard-held', { heard: true, held: true });
  want('a hold stops the signature that a record asks for', held.status === 'yellow' && held.signed === 0, held);
  const critical = await example('heard-critical', { heard: true, readers: [rows(), rows({ C1: 'critical' })] });
  want('a critical gap is not signed by a record', critical.status === 'yellow' && critical.signed === 0, critical);
  const unread = await example('heard-unread', { heard: true, onlyProof: true });
  want('a measurement that nobody read signs nothing', unread.status === 'yellow' && unread.signed === 0, unread);
  const done = 'The scene is green, and within an hour after the installation 20 different cells are measured';
  const later = await green('figure-later', { done });
  want('a figure promised for after the installation stands at the cell word for word', !later.added.length && later.holes.some(g => g.includes(done)), later);
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'A cell is signed as soon as its reading is stored, without a round over the board', run },
];
