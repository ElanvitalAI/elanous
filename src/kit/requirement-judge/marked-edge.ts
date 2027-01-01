// EDGE-ROW-CLOSES-MARKED-EDGE — a review can leave an edge finding that says «the new work is not finished» or «the proof is weak». It lands, but it held
// the cell for ever, also after DIRECTOR had read it and ruled it an edge case (12-28: seven landed heads with no core finding). His row now closes it,
// and the finding becomes a cell of its own, so nothing is lost. Cells about money, secrets, permissions, deletion or customers keep the hold.
import { createHash } from 'node:crypto';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import type { ChecklistAddInput } from '../../release-loop/checklist.js';
import type { GoalContract } from '../goal-contract/index.js';
import { sensitiveGap } from '../cell-proof/sensitive.js';
import { restrictedCell } from './contract-review.js';
import { recordEligible } from './record-eligibility.js';

/** The marked edge findings that DIRECTOR's row of `at` closes for an ordinary cell. Nothing else holds the review. */
export interface MarkedEdges { readonly at: string; readonly findings: readonly string[] }

/** One finding, one cell: every cell that the same landed head belongs to names the same follow-up. */
export const markedEdgeId = (pr: number, finding: string): string =>
  `FU-REVIEW-${pr}-${createHash('sha256').update(finding.replace(/\s+/gu, ' ').trim()).digest('hex').slice(0, 8).toUpperCase()}`; // not-policy: length of a short name

const guarded = /\b(?:secrets?|credentials?|passwords?|permissions?|api[- ]keys?|personal data)\b|비밀|자격 증명|권한|개인정보/iu;
/** Not about money, secrets, permissions, deletion or customers, neither in its words nor in the files it changed. */
export const ordinaryCell = (cell: CellIn, contract: GoalContract | null | undefined, facts: readonly PrFacts[]): boolean =>
  !!contract?.sim && recordEligible(cell, contract, facts) && !restrictedCell({ ...cell, contract })
    && !guarded.test([cell.id, cell.title, cell.doneCriterion, ...contract.core.map(r => r.claim), ...(contract.edges ?? []).map(r => r.case), ...(contract.universe ?? []).map(r => r.event)].join('\n'));

/** Not about money, secrets, permissions, deletion or customers in its own words: a finding and what readers say of it (EDGE-FINDING-READ-BY-TWO). */
export const ordinaryWords = (text: string): boolean => !guarded.test(text) && !sensitiveGap(text) && !restrictedCell({ id: '', title: text });

/** Does the review of this landed head hold a cell? */
export const reviewHolds = (fact: PrFacts, ordinary: boolean): boolean => fact.reviewCoreClear !== true && !(ordinary && (fact.reviewMarkedEdges?.findings.length || fact.reviewFirstRound));

export const markedEdgesOf = (facts: readonly PrFacts[]): { id: string; pr: number; head: string; at: string; finding: string }[] =>
  facts.flatMap(f => f.reviewCoreClear !== true && f.landedHead ? (f.reviewMarkedEdges?.findings ?? []).map(finding => ({ id: markedEdgeId(f.pr, finding), pr: f.pr, head: f.landedHead!, at: f.reviewMarkedEdges!.at, finding })) : []);

export function markedEdgeCell(edge: ReturnType<typeof markedEdgesOf>[number], contract: GoalContract, by = `DIRECTOR ruled it an edge case (${edge.at}).`): ChecklistAddInput {
  const device = contract.sim!.device, proof = { kind: 'sim' as const, ref: `${device}/${edge.id}`, status: 'new' as const }, said = edge.finding.replace(/\s+/gu, ' ').trim();
  return { id: edge.id, title: `Left open by the review of #${edge.pr}: ${said}`.slice(0, 160), dispatchKind: 'code', priority: 'P2', doneCriterion: said, // not-policy: length of a title
    body: `The review of #${edge.pr}@${edge.head.slice(0, 12)} left this edge finding open. ${by}\n\n${edge.finding}`, // not-policy: length of a short commit name
    source: `review of #${edge.pr}@${edge.head.slice(0, 12)}`, origin: { by: 'generator', generator: 'review-edge', purpose: 'work' }, // not-policy: length of a short commit name
    contract: { contract: 'goal-contract@1', sim: { device, status: 'exists' }, core: [{ id: 'C1', claim: said, security4: 'none', proof }],
      edges: [{ id: 'E1', case: `What #${edge.pr} already does stays as it is when this is added: ${said}`, expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: `This case is sent through the product entry: ${said}`, proof }] } } as ChecklistAddInput;
}
