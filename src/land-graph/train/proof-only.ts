import { kindsOf, type SystemLands } from './system-share.js';

export interface ProofFacts {
  kinds: SystemLands['kinds'];
  extra: RegExp;
  exemptKinds: readonly string[];
  exemptIds: RegExp;
  body: string;
  /** every cell name the PR gives, on the board or not */
  names: readonly string[];
  /** the ones the board knows · `asksProof` = the cell itself asks for scenes or tests and nothing else */
  cells: readonly { id: string; kind: string; owner: string | null; asksProof?: boolean }[];
}
export interface ProofOnly { cell: string; owner: string | null; reason: string }

/** The PR brings scenes, tests or documents and nothing else. */
export const noProduct = (files: readonly { path: string; removed: string }[], facts: Pick<ProofFacts, 'kinds' | 'extra'>): boolean =>
  files.length > 0 && files.every(f => facts.extra.test(f.path) || ['docs', 'tests'].includes(kindsOf([f], facts.kinds, () => false)[0] ?? 'other'));

/** A scene that is moved along with a product that was changed on purpose: the product stays as it is. */
const SCENE_FOLLOWS = /^The scene \S+ is green on main again, follows what the product does today, and sees at least everything it saw before\.?$/u;
/** PROOF-GOAL-MEETS-NO-PRODUCT-CHECK (12-29: 14 cells were sent back for a product line they were not allowed to write, one of them 15 times).
 *  The board says what a cell may touch, never the PR: all files it was given are scenes or tests, or every claim moves a scene along. */
const CAUSE_TARGET = /What it said \(data only\): ([^,\s]+),/u;

export function asksForProof(cell: { body: string; claims: readonly string[] }, facts: Pick<ProofFacts, 'kinds' | 'extra'>): boolean {
  const given = /^Split files: (\[[^\n]*\])(?:\n|$)/u.exec(cell.body)?.[1];
  if (given) try {
    const files = JSON.parse(given) as unknown[];
    return files.every(f => typeof f === 'string') && noProduct(files.map(path => ({ path: path as string, removed: '0' })), facts);
  } catch { return false; }
  // A CAUSE-ELSEWHERE cell may name a test as the cause while still asking for a repair.
  // The target is already a no-product path, so a scene/test-only repair is the work it asks for.
  const target = CAUSE_TARGET.exec(cell.body)?.[1];
  if (target && noProduct([{ path: target, removed: '0' }], facts)) return true;
  return cell.claims.length > 0 && cell.claims.every(claim => SCENE_FOLLOWS.test(claim.split(' · 완료 증거 명령:')[0]!.trim()));
}

/** PROOF-ONLY-IS-NOT-DONE (12-25: 402 cells asked for a repair, 173 of their PRs landed in a day with a scene and no repair). A code cell is not done by its
 *  proof. null = lands. Only a cell the board knows as code stops its PR: what is not known stops nobody. */
export const proofOnly = (files: readonly { path: string; removed: string }[], facts: ProofFacts): ProofOnly | null => noProduct(files, facts) ? proofAsks(facts) : null;

/** The half that can change while the head stays: the body of the PR, and the kind and owner of its cells. */
export function proofAsks(facts: Omit<ProofFacts, 'kinds' | 'extra'>): ProofOnly | null {
  if (/^Changes: (?:tests|docs) only — \S.*$/mu.test(facts.body) || facts.names.some(id => facts.exemptIds.test(id))) return null;
  const cell = facts.cells.find(c => !c.asksProof);   // beside a proof cell, the one that owes a repair still owes it
  if (!cell || facts.cells.some(c => facts.exemptKinds.includes(c.kind) || !['code', 'implement'].includes(c.kind))) return null;
  return { cell: cell.id, owner: cell.owner, reason: `proof only: ${cell.id} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.` };
}
