// Which promises are about money, secrets, permissions, deletion or customers. For these one doubt of one reader is enough to refuse.
import type { GoalContract } from '../goal-contract/index.js';
import { sensitiveWords } from '../goal-contract/sensitive-words.js';
import { asksRedBefore } from '../goal-contract/red-before.js';

/** Words of a gap, in the plain English of a reader. A cell can be ordinary by its rows and still show a gap of this kind. */
const GAP = /\bkeys?\b|credential|customer|private|billing|payment|\bcharge[ds]?\b|\bprices?\b|\bcredits?\b|unauthori[sz]ed|\bsecur/iu;
export function sensitiveContract(contract: GoalContract): boolean {
  return contract.core.some(r => r.security4 !== 'none') ||
    [...contract.core.map(r => r.claim), ...contract.edges.map(r => r.case), ...(contract.universe ?? []).map(r => r.event)].some(text => sensitiveWords(text));
}
export const sensitiveGap = (text: string): boolean => sensitiveWords(text) || GAP.test(text);
/** NO-RED-BEFORE-IN-THE-JUDGE (CEO 12-29 02:34): only the feature that ended a red owes that red. These cells still need a scene that was red without the change:
 *  the ones that repair a red that happened, and the sensitive ones, where one weak scene costs more than a second look. */
export const needsRed = (contract: GoalContract): boolean => sensitiveContract(contract) || !!contract.repairs_red || !!contract.red_test ||
  [...contract.core.map(r => r.claim), ...contract.edges.map(r => r.case), ...(contract.universe ?? []).map(r => r.event)].some(asksRedBefore);
