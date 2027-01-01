// LANDED-COMMIT-IS-THE-PROOF: when a receipt that measured the landing commit (the head conflicts with today's main) speaks for a cell.
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import { sensitiveWords } from '../goal-contract/sensitive-words.js';

export const LANDING_GUARDED = /\b(?:money|payments?|billing|financ\w*|customers?|delet\w*|destroy\w*|secrets?|credentials?|passwords?|permissions?|api[- ]keys?|personal data|security)\b|결제|금융|금전|고객|삭제|비밀|자격 증명|권한|개인정보|보안/iu;
/** Why a receipt of the landing commit does not speak for this cell · null = it does. Cells about money, secrets, permissions, deletion or customers, a cell
 *  without a contract and a commit that is not the known landing keep the receipt merged with main. The cell's own scene is asked for on today's main (body.ts). */
export function landingCommitRefusal(cell: CellIn, f: Pick<PrFacts, 'files' | 'filesLanding' | 'receipt'>, securityPaths: readonly string[]): string | null {
  if (!f.receipt?.landingCommit || f.receipt.landingCommit !== f.filesLanding) return 'the measured landing commit is not the known one';
  const c = cell.contract;
  if (!c) return 'receipt of the landing commit: the cell has no completion rows';
  const promise = [cell.id, cell.title, cell.doneCriterion, ...c.core.map(r => r.claim), ...(c.edges ?? []).map(r => r.case), ...(c.universe ?? []).map(r => r.event)].join('\n');
  const words = [promise, ...(f.files ?? ['security'])].join('\n');
  return securityPaths.length || c.core.some(r => r.security4 !== 'none') || LANDING_GUARDED.test(words) || sensitiveWords(promise) ? 'receipt of the landing commit: not for money, secrets, permissions, deletion or customers' : null;
}
