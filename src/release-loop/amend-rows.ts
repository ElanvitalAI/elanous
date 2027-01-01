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
import { contractRowsState, copiedRowLine, copiedRows } from '../kit/goal-contract/copied-rows.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import { directorAllowsNoEdge } from '../kit/requirement-judge/edge-ruling.js';
import { promiseOrdinary } from '../kit/requirement-judge/record-eligibility.js';
import { checklistHistory, listChecklist, contractAsWritten, setItemIfSnapshot, type ChecklistItem } from './checklist.js';

export interface AmendRowsInput {
  readonly version: string; readonly id: string;
  /** the contract the writer read; another contract on the board refuses the write */
  readonly expected: GoalContract;
  readonly edge?: string; readonly event: string;
  /** instead of an edge: why the words said before the work name no boundary. For a cell that a recorded failure made, and for an
   *  ordinary cell whose edge is a sentence of many cells, when the checker looked for a boundary too and found none. */
  readonly noEdge?: string;
  /** what the checker answered to «which boundary do the words before the work name?»: `none`, or the boundary */
  readonly boundary?: string;
  /** what the old rows asked that the new ones do not, and the cell that keeps it (`none` when nothing leaves) */
  readonly leaving: string;
  /** the company of the model that wrote the rows, and of the one that checked them, e.g. `google`, `openai` */
  readonly author: string; readonly checker: string;
  readonly verdict: 'accept' | 'refuse'; readonly why: string;
}
export const MARK = 'rows:';
/** The makers of cells from a recorded failure name them so (failure inbox, clear sweep). */
const FAULT_CELL = /^(?:FU-RECOVERY|FAIL-STRUCT|CLEAR-TYPECHECK|FU-MAIN)-[0-9A-F]{8,}/;
const GUARDED = /\b(?:permission|secret|credential|password)s?\b|권한|비밀/iu; // not-policy: the words that keep an edge row

// A condition or a numeric threshold is different from a generic list of boundary inputs.
export function namesCondition(text: string): boolean {
  return /(?:→|⇒|->|=>)|\b(?:when|if|unless|after|more\s+than)\b|하면|때|넘으면|실패|거부|차단|\d\s*(?:%|회|번|개|건|초|분|시간|일|이상|이하|초과|미만)|(?:at least|at most|over|under|less than|greater than|최소|최대)\s*\d|\d+\s*(?:or more|or less|times|errors|failures|alerts)/iu.test(text);
}

// Only the stock placeholders already used by the board are known not to name a boundary.
// Other prose cannot be classified safely by a vocabulary of condition words.
export function stockEdge(text: string): boolean {
  return /^(?:Inputs outside the reported failures keep their current results|An input that does not meet the done criterion|An old edge(?: of FU-RECOVERY-[0-9A-F-]+)?)$/u.test(text);
}

export function cellOf(version: string, id: string): { item: ChecklistItem & { contract: GoalContract } } {
  const item = listChecklist(version).items.find(i => i.id === id);
  if (!item?.contract) throw new CliUserError(`${id} has no contract on ${version}`, 'Register its contract first');
  return { item: item as ChecklistItem & { contract: GoalContract } };
}

export function write(version: string, item: ChecklistItem & { contract: GoalContract }, contract: GoalContract, by: string, reason: string, check?: Parameters<typeof setItemIfSnapshot>[6]): GoalContract {
  // The board corrects the address of a scene that has moved. What it is asked to hold is compared, not what was written here before that.
  contract = contractAsWritten(contract, item.id);
  // The done criterion is passed as it was read, so a rewrite of rows can never move it, and a change of it since then refuses the write.
  setItemIfSnapshot(version, item.id, { contract, reason, ...(item.doneCriterion ? { doneCriterion: item.doneCriterion } : {}) }, by, { title: item.title, status: item.status, evidence: item.evidence, doneCriterion: item.doneCriterion, contract: item.contract }, undefined, check);
  const back = cellOf(version, item.id).item.contract;
  if (!isDeepStrictEqual(back, contract)) throw new Error(`${item.id}: the board does not hold the rows that were written`);
  return back;
}

export function amendRows(input: AmendRowsInput, by: string): GoalContract {
  const no = (why: string, next: string): never => { throw new CliUserError(`${input.id}: ${why}`, next); };
  const [edge, noEdge, event, leaving, author, checker, why] = [input.edge ?? '', input.noEdge ?? '', input.event, input.leaving, input.author, input.checker, input.why].map(s => s.trim()) as [string, string, string, string, string, string, string];
  if (!edge === !noEdge || !event) no('a new edge and a new event are both needed', 'Write one of each; a recorded fault without a boundary has noEdge with the reason instead of edge');
  if (!leaving) no('it is not said what leaves the cell', 'Name each part that leaves and the cell that keeps it, or say none');
  if (!author || !checker || author.toLowerCase() === checker.toLowerCase()) no('the writer and the checker are the same company', 'Have a model of another company check the rows');
  if (input.verdict !== 'accept') no(`the checker refused the rows${why ? `: ${why}` : ''}`, 'Write them again; the old rows stay');
  const { item } = cellOf(input.version, input.id);
  const old = item.contract;
  if (!isDeepStrictEqual(old, input.expected)) no('the contract changed after it was read', 'Read it again and check the rows against it');
  if (!old.edges[0] && !old.fault_without_edge || !old.universe?.[0]) no('the contract has no edge or no event to rewrite', 'Register both rows first');
  // Compare to the earliest retained contract, not just the immediately preceding rewrite.
  const first = checklistHistory(input.id).filter(h => h.version === input.version && h.field === 'contract')
    .sort((a, b) => a.seq - b.seq)[0];
  const original = (first?.from as GoalContract | undefined)?.edges?.[0]?.case ?? old.edges[0]?.case;
  const named = original && !stockEdge(original);
  const allowed = directorAllowsNoEdge(input.id);
  if (noEdge && original && namesCondition(original) && !allowed)
    no('the old edge names a condition', 'Keep the edge, or obtain a DIRECTOR NO-EDGE-<cell> decision');
  // Only an unchanged edge or an explicitly additive logging clause is mechanically checkable.
  // For any other rewrite we cannot establish preservation; defer to DIRECTOR.
  if (edge && named && edge !== original && edge !== `${original}; log it` && !allowed)
    no('cannot establish that the original boundary is kept', 'Keep the original edge wording, or obtain a DIRECTOR NO-EDGE-<cell> decision');
  if (noEdge && !FAULT_CELL.test(input.id)) {
    const edges = copiedRows(listChecklist(input.version).items).filter(row => row.field === 'edge' && row.cells.includes(input.id));
    if (!edges.length) no('only a cell made from a recorded failure, or one whose edge is a sentence of many cells, may have no edge', 'Write the edge of this cell');
    if (!promiseOrdinary(item, old) || GUARDED.test([item.title, item.doneCriterion, ...old.core.map(r => r.claim), ...old.edges.map(r => r.case), ...old.universe!.map(r => r.event)].join('\n'))) no('a cell about money, secrets, permissions, deletion or customers owes an edge', 'Write the edge of this cell');
    if (input.boundary?.trim() !== 'none') no(`the checker did not find that the text names no boundary${input.boundary ? `: ${input.boundary}` : ''}`, 'Write that boundary as the edge');
  }
  if (noEdge && named && !allowed)
    no('the old edge meaning is uncertain', 'Keep the edge, or obtain a DIRECTOR NO-EDGE-<cell> decision');
  if (noEdge && old.edges.length > 1) no('the cell has more edges than the first', 'Keep them, or say of each where it goes');
  if (edge && !old.edges[0]) no('the cell has no edge row to rewrite', 'Put back the old rows first: eln release checklist rows <id> --undo');
  const contract: GoalContract = { ...old, ...(noEdge ? { fault_without_edge: noEdge } : {}), edges: noEdge ? [] : old.edges.map((r, i) => i ? r : { ...r, case: edge }), universe: old.universe!.map((r, i) => i ? r : { ...r, event }) };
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
