// S: a cell whose scene was run and read by two conversations is still held when one review of the whole cell calls a row broken. C (12-31): 55 of 122 ordinary cells with an
// accepted proof stood there; 11 for an edge or a test event alone, others by a review of older code, or by one that only said the code it was shown does not prove the row.
// Q: which broken row still holds? A: the CEO's rule of 12-25 (scenes are enough, a gap at the edge becomes a follow-up, only the critical holds), read from the record of the review:
//   an old finding still there, or a new core finding                         holds
//   a core row broken, the same code, by a reader who saw the scene           holds
//   a core row broken, but the code changed, or the code shown was too little  holds, and is asked again with the scene · once for each state of the code
//   only edge or test-event rows broken                                       a follow-up at the cell · asked again first when the review is newer than the proof and never saw the scene
// Observe = the refusal of the judge and `eln release checklist holes` · decide = below · recover = kit/grid/cell-reviews.ts asks again.
import type { CellReviewRecord } from '../../agent-substrate/cell-review-record.js';
import type { EdgeHole } from '../cell-proof/index.js';
import { sensitiveGap } from '../cell-proof/sensitive.js';
import type { GoalContract } from '../goal-contract/index.js';

/** The reader could not see it, which is another thing than seeing that it is wrong. */
const NOT_SHOWN = /증명(?:하지|되지)|입증(?:하지|되지)|검증(?:하지|되지)|확인(?:하지|되지|할 수 없)|판정할 수 없|알 수 없|제공되지|제시되지|드러나지|\bnot (?:shown|proven|proved|established|demonstrated|visible|provided)\b|\b(?:does|do|did) not (?:prove|show|establish|demonstrate|verify)\b|\bcannot (?:be )?(?:determined?|judged?|verif(?:y|ied)|confirm(?:ed)?|established?)\b/iu;
export const onlyNotShown = (reason: string): boolean => NOT_SHOWN.test(reason);
const ASK = 'ask again with the scene on code';
export const askAgainLine = (codeHash: string): string => `${ASK} ${codeHash.slice(0, 12)}`; // not-policy: length of a short name
/** The state of the code for which the judge asks one more review of the cell, or '' when it asks for none. */
export const askedAgainOn = (why: string): string => new RegExp(`${ASK} ([0-9a-f]{12})`, 'u').exec(why)?.[1] ?? '';

export interface RowsLeft { readonly blocking: boolean; /** goes to the cell as follow-ups when it signs */ readonly left: readonly EdgeHole[]; /** one more review, that sees the scene */ readonly ask?: string }
export function rowsLeft(o: { readonly record: CellReviewRecord; readonly contract: GoalContract; readonly rowsHash: string; readonly codeHash: string; readonly provenAt: string; readonly reviewedAt: number }): RowsLeft {
  const { record } = o, holds: RowsLeft = { blocking: true, left: [] };
  if (record.verdict === 'fail' || record.newCoreFindings.length || record.oldFindings.some(f => f.answer.status !== 'gone') || record.rowsHash !== o.rowsHash) return holds;
  const beside = new Set([...o.contract.edges, ...o.contract.universe ?? []].map(r => r.id)), broken = (record.rowAnswers ?? []).flatMap(r => r.status === 'broken' ? [r] : []);
  const core = broken.filter(r => !beside.has(r.id)), left = broken.map(r => ({ row: r.id, text: r.reason.trim() })), ask = askAgainLine(o.codeHash);
  if (!broken.length || left.some(h => sensitiveGap(h.text))) return holds;
  const changed = record.codeHash !== o.codeHash, saw = !!record.sceneShown;
  if (core.length) return changed || !saw && core.every(r => onlyNotShown(r.reason)) ? { ...holds, ask } : holds;
  return saw || Date.parse(o.provenAt) > o.reviewedAt ? { blocking: false, left } : { ...holds, ask };
}
