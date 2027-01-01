// S: a cell signs when its scene is proven and read and when no core finding stands open on its landings. C (12-30): of 133 cells that passed their reading in four hours 35 stood at
// that last step, for findings of weeks ago or because nobody ever finished a review of a landing. The judge takes a review of the whole cell on today's main in their place
// (`eln self review --cell`), and in the eight that were ever made 29 of 31 old findings were gone. But nobody asked for one after 12-25. Q: who asks? A: the grid, in the same
// round that proves and reads. Observe = the judge's own refusals · decide = below · recover = green-verify.ts keeps when a cell may be asked about again.
import { join } from 'node:path';
import { sensitiveContract } from '../cell-proof/sensitive.js';
import { bindPlannedScenes } from '../requirement-judge/contract-evidence.js';
import { askedAgainOn } from '../requirement-judge/cell-review-rows.js';
import { CELL_SECURITY_MODEL } from '../requirement-judge/cell-review-scope.js';
import { readRefusalCache } from '../judge-refusal-cache/index.js';
import type { GoalContract } from '../goal-contract/index.js';
import type { BoardCell } from './green-state-live.js';

/** The yellow cells whose last word of the judge is a missing clear review, the one that waits longest first. Cells about money, secrets, permissions, deletion or customers
 *  stay with a person; so does a cell that a hold names, which would not sign with a review either. */
export function reviewWaits(o: { readonly root: string; readonly board: readonly BoardCell[]; readonly held: (cell: string) => boolean }): string[] {
  const board = new Map(o.board.map(c => [c.id, c]));
  return [...readRefusalCache(join(o.root, 'loop-agents/judge-butler')).values()].filter(r => {
    const c = board.get(r.cell);
    return r.why.startsWith('Complete review_core') && c?.status === 'yellow' && !!c.contract && !o.held(r.cell) && !sensitiveContract(bindPlannedScenes(c.contract as GoalContract, c.id));
  }).sort((a, b) => a.at < b.at ? -1 : 1).map(r => r.cell);
}
/** The state of the code for which the judge asks one more review of this cell, that sees its scene (requirement-judge/cell-review-rows.ts) · '' = none. */
export const askedAgain = (root: string): ((cell: string) => string) => { const rows = readRefusalCache(join(root, 'loop-agents/judge-butler')); return cell => askedAgainOn([...rows.values()].find(r => r.cell === cell)?.why ?? ''); };
/** One review of the whole cell, by the Codex subscription and not by a paid key. The command refuses a cell about the same five things by itself, by its files too. */
export const cellReviewArgs = (cell: string): string[] => ['self', 'review', '--cell', cell, '--save', 'cell', '--json', '--acp', '--acp-backend', 'codex', '--acp-model', CELL_SECURITY_MODEL];
