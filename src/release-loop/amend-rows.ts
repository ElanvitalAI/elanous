/**
 * AMEND-ROWS-ONE-DOOR — the one way to rewrite a cell's own edge and event, before work or after the first implementation.
 *
 * C: until 12-23 rows were rewritten with a plain `set --contract`, so nothing asked who checked them and an easier row passed as well
 *    as a stricter one. A: this door changes only the text of E1 and U1. The core claim, the done criterion and the other rows stay. It asks for
 *    a checker of another company than the writer, refuses a row that other cells share, writes against the contract that was read, reads
 *    the board back, and keeps the old contract in the cell's history so that `undoRows` puts exactly it back.
 */
import { isDeepStrictEqual } from 'node:util';
import { CliUserError } from '../cli/cli-user-error.js';
import { contractRowsState, copiedRowLine } from '../kit/goal-contract/copied-rows.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import { checklistHistory, listChecklist, requireChecklistContract, setItemIfSnapshot, type ChecklistItem } from './checklist.js';

export interface AmendRowsInput {
  readonly version: string; readonly id: string;
  /** the contract the writer read; another contract on the board refuses the write */
  readonly expected: GoalContract;
  readonly edge: string; readonly event: string;
  /** what the old rows asked that the new ones do not, and the cell that keeps it (`none` when nothing leaves) */
  readonly leaving: string;
  /** the company of the model that wrote the rows, and of the one that checked them, e.g. `google`, `openai` */
  readonly author: string; readonly checker: string;
  readonly verdict: 'accept' | 'refuse'; readonly why: string;
}
const MARK = 'rows:';

function cellOf(version: string, id: string): { item: ChecklistItem & { contract: GoalContract } } {
  const item = listChecklist(version).items.find(i => i.id === id);
  if (!item?.contract) throw new CliUserError(`${id} has no contract on ${version}`, 'Register its contract first');
  return { item: item as ChecklistItem & { contract: GoalContract } };
}

function write(version: string, item: ChecklistItem & { contract: GoalContract }, contract: GoalContract, by: string, reason: string, check?: Parameters<typeof setItemIfSnapshot>[6]): GoalContract {
  contract = requireChecklistContract(contract);
  // The done criterion is passed as it was read, so a rewrite of rows can never move it, and a change of it since then refuses the write.
  setItemIfSnapshot(version, item.id, { contract, reason, ...(item.doneCriterion ? { doneCriterion: item.doneCriterion } : {}) }, by, { title: item.title, status: item.status, evidence: item.evidence, doneCriterion: item.doneCriterion, contract: item.contract }, undefined, check);
  const back = cellOf(version, item.id).item.contract;
  if (!isDeepStrictEqual(back, contract)) throw new Error(`${item.id}: the board does not hold the rows that were written`);
  return back;
}

export function amendRows(input: AmendRowsInput, by: string): GoalContract {
  const no = (why: string, next: string): never => { throw new CliUserError(`${input.id}: ${why}`, next); };
  const [edge, event, leaving, author, checker, why] = [input.edge, input.event, input.leaving, input.author, input.checker, input.why].map(s => s.trim()) as [string, string, string, string, string, string];
  if (!edge || !event) no('a new edge and a new event are both needed', 'Write one of each');
  if (!leaving) no('it is not said what leaves the cell', 'Name each part that leaves and the cell that keeps it, or say none');
  if (!author || !checker || author.toLowerCase() === checker.toLowerCase()) no('the writer and the checker are the same company', 'Have a model of another company check the rows');
  if (input.verdict !== 'accept') no(`the checker refused the rows${why ? `: ${why}` : ''}`, 'Write them again; the old rows stay');
  const { item } = cellOf(input.version, input.id);
  const old = item.contract;
  if (!isDeepStrictEqual(old, input.expected)) no('the contract changed after it was read', 'Read it again and check the rows against it');
  if (!old.edges[0] || !old.universe?.[0]) no('the contract has no edge or no event to rewrite', 'Register both rows first');
  const contract: GoalContract = { ...old, edges: old.edges.map((r, i) => i ? r : { ...r, case: edge }), universe: old.universe!.map((r, i) => i ? r : { ...r, event }) };
  return write(input.version, item, contract, by, `${MARK} written by ${author}, checked by ${checker} · leaves: ${leaving} · ${why}`, items => {
    const { rows } = contractRowsState({ id: item.id, contract }, items);
    if (rows.length) no(rows.map(copiedRowLine).join('\n'), 'Write rows that only this cell can have');
  });
}

/** Put back the contract from before the last `amendRows` of this cell. Refused when somebody changed the contract since. */
export function undoRows(version: string, id: string, by: string): GoalContract {
  const { item } = cellOf(version, id);
  const last = checklistHistory(id).filter(h => h.version === version && h.field === 'contract').sort((a, b) => a.seq - b.seq).at(-1);
  if (!last?.reason?.startsWith(MARK) || !isDeepStrictEqual(last.to, item.contract))
    throw new CliUserError(`${id}: its last contract change was not a rewrite of its rows`, `See: eln release checklist history ${id}`);
  return write(version, item, last.from as GoalContract, by, `undo of ${last.reason.slice(0, 200)}`);
}
