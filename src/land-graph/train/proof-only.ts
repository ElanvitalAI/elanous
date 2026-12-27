import { kindsOf, type SystemLands } from './system-share.js';

export interface ProofFacts {
  kinds: SystemLands['kinds'];
  extra: RegExp;
  exemptKinds: readonly string[];
  exemptIds: RegExp;
  body: string;
  /** every cell name the PR gives, on the board or not */
  names: readonly string[];
  /** the ones the board knows */
  cells: readonly { id: string; kind: string; owner: string | null }[];
}
export interface ProofOnly { cell: string; owner: string | null; reason: string }

/** The PR brings scenes, tests or documents and nothing else. */
export const noProduct = (files: readonly { path: string; removed: string }[], facts: Pick<ProofFacts, 'kinds' | 'extra'>): boolean =>
  files.length > 0 && files.every(f => facts.extra.test(f.path) || ['docs', 'tests'].includes(kindsOf([f], facts.kinds, () => false)[0] ?? 'other'));

/** PROOF-ONLY-IS-NOT-DONE (12-25: 402 cells asked for a repair, 173 of their PRs landed in a day with a scene and no repair). A code cell is not done by its
 *  proof. null = lands. Only a cell the board knows as code stops its PR: what is not known stops nobody. */
export const proofOnly = (files: readonly { path: string; removed: string }[], facts: ProofFacts): ProofOnly | null => noProduct(files, facts) ? proofAsks(facts) : null;

/** The half that can change while the head stays: the body of the PR, and the kind and owner of its cells. */
export function proofAsks(facts: Omit<ProofFacts, 'kinds' | 'extra'>): ProofOnly | null {
  if (/^Changes: (?:tests|docs) only — \S.*$/mu.test(facts.body) || facts.names.some(id => facts.exemptIds.test(id))) return null;
  const cell = facts.cells[0];
  if (!cell || facts.cells.some(c => facts.exemptKinds.includes(c.kind) || !['code', 'implement'].includes(c.kind))) return null;
  return { cell: cell.id, owner: cell.owner, reason: `proof only: ${cell.id} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.` };
}
