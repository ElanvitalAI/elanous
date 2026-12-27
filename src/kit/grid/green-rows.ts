// The rows of a cell's contract as the part lists write them: core, edges, universe, each with its text. One place, so that the reader of the board, the
// maker of a list and the measuring always speak of the same text.
import { parseGoalContract } from '../goal-contract/index.js';

export interface ContractRow { readonly id: string; readonly text: string; readonly ref: string; readonly security4?: string }
export function contractRows(contract: unknown): ContractRow[] {
  const parsed = parseGoalContract(contract); if ('error' in parsed) return [];
  const c = parsed.value;
  return [...c.core.map(r => ({ id: r.id, text: r.claim, ref: r.proof.ref, security4: r.security4 as string })), ...c.edges.map(r => ({ id: r.id, text: r.case, ref: r.proof.ref })), ...(c.universe ?? []).map(r => ({ id: r.id, text: r.event, ref: r.proof.ref }))];
}
/** The rows of the cells on the running board. */
export async function boardRows(): Promise<(cell: string) => [string, string][] | undefined> {
  const { listChecklist } = await import('../../release-loop/checklist.js'), { boardVersion } = await import('../../release-loop/board-version.js');
  const items = new Map(listChecklist(boardVersion()).items.map(item => [item.id, item.contract]));
  return cell => items.has(cell) ? contractRows(items.get(cell)).map(r => [r.id, r.text]) : undefined;
}
