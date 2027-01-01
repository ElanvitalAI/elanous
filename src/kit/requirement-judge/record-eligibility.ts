import { security4Hits, type CellIn, type PrFacts } from '../../judge-butler/done-when.js';
import type { GoalContract } from '../goal-contract/index.js';
import { sensitiveWords } from '../goal-contract/sensitive-words.js';

/** The same exclusion applies to cell-review records and undo records. */
const sensitivePath = /\b(?:money|payment|billing|finance|financial|customer|secret|secrets|permission|permissions|delete|deletion|destroy)\b|결제|금융|고객|비밀|권한|삭제/iu;
export function recordPathsEligible(files: readonly string[]): boolean {
  return !security4Hits(files).length && !files.some(path => sensitivePath.test(path));
}

/** What the cell promises. The standing rules of a contract («no customer names in git» in `stop`) name these words and say nothing about the work. */
const promised = (cell: CellIn, contract: GoalContract): string => [cell.id, cell.title, cell.doneCriterion, ...contract.core.map(r => r.claim),
  ...(contract.edges ?? []).map(r => r.case), ...(contract.universe ?? []).map(r => r.event)].join('\n');

/** Nothing the cell promises touches money, customers, deletion or one of the four guarded kinds. */
export const promiseOrdinary = (cell: CellIn, contract: GoalContract): boolean =>
  contract.core.every(row => row.security4 === 'none') && !sensitiveWords(promised(cell, contract));

export function recordEligible(cell: CellIn, contract: GoalContract | null | undefined, facts: readonly PrFacts[]): boolean {
  return !!contract && promiseOrdinary(cell, contract) &&
    facts.length > 0 && facts.every(f => !!f.landedHead && !!f.files && !f.landingFilesUnread && recordPathsEligible(f.files));
}
