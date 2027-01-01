// 12-27 to 12-30: every reading that found only small gaps was thrown away. Its follow-up cell carried a word the board does not take («잘못된 종류: code»), and two more would
// have been refused for a fifth core row. The older scenes took the follow-up with a stand-in for the board, so they stayed green. Here the board's own door takes it, with all its checks.
// Real: the store's door, `addItem`, the judge's round and its signature. Synthetic: the repository, the answers of the readers.
import type { RowReading } from '../../../kit/cell-proof/index.js';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const run = withSceneProofs(async ({ green, yellow, want, rows }) => {
  const one = await green('one-small-gap', { realBoard: true, readers: [rows({ E1: 'edge' }), rows()] });
  want('one gap stands at the cell and the board gets nothing', !one.added.length && one.holes.length === 1, one);
  // Two readers with other words for each row: six gaps, all of them kept.
  const words = (who: string): RowReading[] => ['C1', 'E1', 'U1'].map(row => ({ row, seen: true, line: 'if (!approval) throw', hole: 'edge' as const, text: `${row} ${who} is not looked at` }));
  const six = await green('six-small-gaps', { realBoard: true, readers: [words('at night'), words('by day')] });
  want('six gaps stand at the cell, each word for word', six.holes.length === 6 && ['C1', 'E1', 'U1'].every(row => ['at night', 'by day'].every(who => six.holes.includes(`${row}: ${row} ${who} is not looked at`))), six.holes);
  // A gap that a person has to see: money, secrets, permissions, deletion or customers. The real board takes its card, and only this gap stands on it.
  const paid: RowReading[] = words('at night').map(r => r.row === 'E1' ? { ...r, text: 'a payment that is charged twice is not looked at' } : r);
  const money = await green('gap-for-a-person', { realBoard: true, readers: [paid, rows()] });
  want('a gap about money is a card for a person at once', money.added.join() === 'FU-EDGE-CELL-GAP-FOR-A-PERSON' && money.gaps.length === 1 && money.gaps[0]!.includes('charged twice') && !money.gaps[0]!.includes('C1 at night') && money.holes.length === 3, money);
  const lost = await yellow('board-refuses', /FU-EDGE-CELL-BOARD-REFUSES is not on the board/u, { readers: [paid, rows()], registerFails: true });
  want('a good reading is stored although its card could not be made', lost.stored.join() === 'proved,edge-hole', lost.stored);
  await yellow('card-lost', /not on the board/u, { readers: [paid, rows()], followUpLost: true });
});
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'AN-EDGE-READING-REACHES-THE-STORE', title: 'A reading that finds only small gaps is stored with them, no cell is made of them, and the judge signs', run }];
