import { security4Hits, type CellIn, type PrFacts } from '../../judge-butler/done-when.js';
import type { GoalContract } from '../goal-contract/index.js';

/** The same exclusion applies to cell-review records and undo records. */
const sensitive = /\b(?:money|payment|billing|finance|financial|customer|delete|deletion|destroy)\b|결제|금융|고객|삭제/iu;
export function recordPathsEligible(files: readonly string[]): boolean {
  return !security4Hits(files).length && !files.some(path => sensitive.test(path));
}

export function recordEligible(cell: CellIn, contract: GoalContract | null | undefined, facts: readonly PrFacts[]): boolean {
  return !!contract && contract.core.every(row => row.security4 === 'none') &&
    !sensitive.test(`${cell.id} ${cell.title ?? ''} ${cell.doneCriterion ?? ''} ${JSON.stringify(contract)}`) &&
    facts.length > 0 && facts.every(f => !!f.landedHead && !!f.files && recordPathsEligible(f.files));
}
