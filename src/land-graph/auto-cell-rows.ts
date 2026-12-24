import { parseGoalContract, type GoalContract } from '../kit/goal-contract/index.js';
import { contractRowsState, copiedRows } from '../kit/goal-contract/copied-rows.js';
import type { ChecklistItem } from '../release-loop/checklist.js';
import type { MergedPr } from './main-cell-link.js';

export const WAITING_ROWS = 'Waiting for completion rows.';

/** Refuse incomplete, drafted, copied, or ungrounded answers. A model answer is never a template fallback. */
export function ownAutoRows(raw: unknown, pr: MergedPr, id: string, board: readonly ChecklistItem[]): GoalContract | null {
  const parsed = parseGoalContract(raw);
  if ('error' in parsed) return null;
  const c = parsed.value;
  if (c.core.length !== 1 || c.edges.length !== 1 || c.universe?.length !== 1) return null;
  const proof = c.core[0]!.proof;
  if (proof.kind !== 'sim' || !/^[a-z][a-z0-9-]*\/[A-Z0-9][A-Z0-9-]*$/u.test(proof.ref) || proof.ref.endsWith('/BUILD-SIM-DEVICE')) return null;
  if (!c.sim || c.sim.status !== 'exists' || c.sim.device !== proof.ref.split('/')[0]) return null;
  if ([c.edges[0]!.proof, c.universe[0]!.proof].some(p => p.kind !== 'sim' || p.ref !== proof.ref)) return null;
  if (c.core[0]!.security4 === 'unknown') return null;
  const texts = [c.core[0]!.claim, c.edges[0]!.case, c.universe[0]!.event];
  const terms = new Set((pr.title.toLowerCase().match(/[\p{L}]{2,}/gu) ?? []).filter(w => !['that', 'with', 'from', 'this', 'into', 'when', 'does', 'pull', 'request'].includes(w)));
  if (!terms.size || texts.some(t => ![...terms].some(w => t.toLowerCase().includes(w)))) return null;
  const cell = { id, contract: c };
  const candidates = [...board.filter(i => i.id !== id), cell];
  // A copied row is refused even on its second occurrence, before the board-wide three-copy notice.
  const duplicates = copiedRows([...candidates, { id: `${id}-COPY-CHECK`, contract: c }]);
  if (contractRowsState(cell, board).state !== 'own' || duplicates.some(r => r.cells.includes(id))) return null;
  return c;
}
