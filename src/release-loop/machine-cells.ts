// The cells that machines write (CEO 12-31 «자동 생성원인을 확인하고 품질을 높이거나 제거»). What such a cell must say stands in graphs/policies/principles-lint.yaml
// (machine-cell-says-its-fault); here a refused one is counted under its writer, and one about money, secrets, permissions, deletion or customers becomes a
// card for a person, so that no such failure is lost.
import { sensitiveWords } from '../kit/goal-contract/sensitive-words.js';
import { machineCellLacks } from '../kit/principles-lint/index.js';
import { loadPrinciplesPolicy } from '../kit/principles-lint/index.js';
import { sensitiveContract } from '../kit/cell-proof/sensitive.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import type { ChecklistAddInput } from './checklist.js';
import { debug } from '../debug/log.js';
import * as store from './feature-store.js';

const said = (input: ChecklistAddInput): string => { const c = input.contract as GoalContract | undefined;
  return [input.title, input.body, input.doneCriterion, ...(c ? [...(c.core ?? []).map(r => r.claim), ...(c.edges ?? []).map(r => r.case), ...(c.universe ?? []).map(r => r.event)] : [])].filter(Boolean).join('\n'); };
/** The same with a row that names the kind. «unknown» is the word of a draft and makes no card by itself. */
const aboutSensitive = (input: ChecklistAddInput): boolean => !!sensitiveWords(said(input)) || ((input.contract as GoalContract | undefined)?.core ?? []).some(r => !['none', 'unknown', undefined].includes(r.security4));

/** Its words or its promise speak of money, secrets, permissions, deletion or customers. */
export function sensitiveCell(input: ChecklistAddInput): boolean {
  const contract = input.contract as GoalContract | undefined;
  return !!sensitiveWords(said(input)) || !!contract && sensitiveContract(contract);
}

export function machineCard(input: ChecklistAddInput): ChecklistAddInput {
  if (input.origin?.by !== 'generator') return input;
  const rule = loadPrinciplesPolicy().rules.find(r => r.check === 'machine-cell'), lacks = rule && machineCellLacks(input, rule);
  if (!lacks || !aboutSensitive(input)) return input;
  const ended = !!input.origin.generator && !!rule.params.ended?.includes(input.origin.generator);
  // A silent machine often names no proof either; the card must not fall at that next rule.
  // A machine whose cells ended makes no card of its own either; this one is the door's, and its name says so.
  return { ...input, ...(ended ? { origin: { ...input.origin, generator: `door-for-${input.origin.generator}` } } : {}), dispatchKind: 'decision', doneProof: input.doneProof ?? { universe: 'test', command: `eln release checklist history ${input.id}` }, body: [input.body, `A card for a person: ${lacks}, and it is about money, secrets, permissions, deletion or customers.`].filter(Boolean).join('\n') };
}

export function recordRefusal(version: string, input: ChecklistAddInput, why: string): void {
  if (input.origin?.by === 'generator') store.machineRefused({ maker: input.origin.generator ?? 'unnamed', id: String(input.id ?? 'no id'), version, title: String(input.title ?? ''), why, at: new Date().toISOString() });
}

/** The cell stands on a board already: its failure is not lost, and a writer that looks again is no refusal. */
const STANDS_ALREADY = /^(?:다른 판에 )?이미 있는 칸/u;

/** Count one cell that the door turned away. The book is in the same store as the board; when that is what failed, the writer still gets the first error. */
export function noteRefusal(version: string, input: ChecklistAddInput, error: unknown): void {
  const why = error instanceof Error ? error.message : String(error);
  if (STANDS_ALREADY.test(why)) return;
  try { recordRefusal(version, input, why); }
  catch (failed) { debug.log('release-loop.machine-cells', 'refusal-not-counted', { version, id: input.id, why, error: String(failed) }); }
}

/** Offer a machine's cell to the board; when it is turned away, that is counted and goes on to the writer as before. */
export function countRefusal<T>(version: string, input: ChecklistAddInput, add: () => T): T {
  try { return add(); }
  catch (error) { noteRefusal(version, input, error); throw error; }
}
