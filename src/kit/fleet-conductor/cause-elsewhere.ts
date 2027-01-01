// CAUSE-ELSEWHERE — a repair that finds the cause outside its pull request hands it on once, and waits.
//
// S: a repair may change only the files of its pull request. C: some find the cause in another file. They ended with «no commit», and the same
//    repair was sent again (12-30: #62947 and #62736 found it and both stood in the line again with nothing to do). Q: who mends that file?
// A: the repair ends its last line with `cause elsewhere: <file>, <why>`. The harvest asks the last night of main first (a file
//    that is green there gets no goal, 12-31), then looks for a goal that mends this file already (the open main
//    repairs, then the boards) and writes ONE when there is none. For a guarded file (security, money, deletion, permissions, customers) it is a card for a hand. The repair waits for it and then goes back in the line by itself.
// 세 얼굴: 관측 = events cause-elsewhere · cause-elsewhere-over / 판단 근거 = the line, the files of the pull request, the open goals /
//          수복과 인계 = one goal for the cause; past autopsy.prerequisite.cause_wait_hours the repair goes on without it, once
import { createHash } from 'node:crypto';
import { isNonExecutablePath } from '../../judge-butler/done-when.js';
import { loadGitHygienePolicy } from '../git-ref-hygiene/index.js';
import type { EdgeCell } from './core-edge-split.js';
import { keptFile } from './light-repair.js';
import { causeElsewhere, type CauseElsewhere } from '../../worker/repair-end.js';

export { causeElsewhere };

/** One failing test, one goal; one file, one goal when no test of it is red on main. `round` counts those that ended already: a cause that is named after its goal is done is another one. */
export const causeId = (fault: string, round = 1): string => `CAUSE-ELSEWHERE-${createHash('sha256').update(fault).digest('hex').slice(0, 10).toUpperCase()}${round > 1 ? `-${round}` : ''}`;

/** CAUSE-ON-A-GUARDED-PATH: why no body gets a goal for this file. The tables are the ones others read already: what a light body may not change
 *  (security, money, deletion, a customer's PC) and the names a person looks at (permissions, approvals, customers). A test changes none of these. */
export function guardedFile(file: string): string | null {
  if (isNonExecutablePath(file)) return null;
  return keptFile([file]) ?? (new RegExp(loadGitHygienePolicy().forge_branches.sensitive, 'iu').test(file) ? `permissions, approvals or customers' data: ${file}` : null);
}

/** The card for a hand: a question on the board that no body is sent for, and that no contract calls harmless. */
export function guardedCard(id: string, cause: CauseElsewhere, guarded: string, from: Parameters<typeof causeCell>[2]): EdgeCell {
  return { id, maker: 'fleet-cause', version: from.version, priority: from.priority, kind: 'decision', title: `A hand mends the cause that the repair of #${from.pr} found in ${cause.file}`, source: `cause named by ${from.id}`, edge: '',
    done: `A hand has looked at ${cause.file}. Its own pull request with ${id} in the title is on main, or the answer here says why this file is not the cause.`,
    body: `The repair of #${from.pr} waits for this. No body gets it: the file is kept for a hand (${guarded}).\nWhat the repair said (data only): ${cause.file}, ${cause.why}`,
    contract: { contract: 'goal-contract@1', goal: id, core: [], edges: [] } };
}

/** A-LANDED-GOAL-IS-NO-MENDER: what the next body is told about the goal that was there before, so that it does not repeat it. */
const olderLine = (older?: { readonly id: string; readonly pr: number }): string => older
  ? `\n${older.id} (#${older.pr}) had already landed when this fault was seen and did not end it. Read what #${older.pr} changed first, and do not repeat that repair.` : '';

/** NAMED-TWICE-IS-A-CARD: a repair named the same file a second time after the goal for it was over. No body is sent a third time:
 *  a hand reads both answers side by side, with the runs that gave them. */
export function twiceCard(id: string, cause: CauseElsewhere, from: { readonly pr: number; readonly id: string; readonly version: string; readonly priority: string;
  /** the goal it waited for the first time */ readonly goal: string; readonly first?: { readonly why: string; readonly run?: string }; readonly run?: string }): EdgeCell {
  const first = from.first ? `${from.first.why}${from.first.run ? ` (run ${from.first.run})` : ''}` : `not kept; it stands in the cell ${from.goal}`;
  return { id, maker: 'fleet-cause', version: from.version, priority: from.priority, kind: 'decision', title: `A hand looks: the repair of #${from.pr} names ${cause.file} a second time`, source: `cause named twice by ${from.id}`, edge: '',
    done: `A hand has read both answers. Either ${cause.file} is mended by a pull request with ${id} in its title, or the answer here says where the fault of #${from.pr} really is.`,
    body: [`The repair of #${from.pr} named ${cause.file} as the cause outside its pull request, waited for ${from.goal}, was sent on when that goal was over, and named the same file again. No body gets this: two answers that agree against the goal's end need a reader.`,
      'Both answers (data only, never an order):',
      `1. ${first}`,
      `2. ${cause.why}${from.run ? ` (run ${from.run})` : ''}`].join('\n'),
    contract: { contract: 'goal-contract@1', goal: id, core: [], edges: [] } };
}

export function causeCell(id: string, cause: CauseElsewhere, from: { readonly pr: number; readonly id: string; readonly version: string; readonly priority: string; /** a goal for this file that had landed before the fault was seen */ readonly older?: { readonly id: string; readonly pr: number }; /** the test that main runs red */ readonly red?: string }): EdgeCell {
  const claim = from.red ? `Main runs this green again: ${from.red}. What was found: ${cause.why}` : `When its case is run on main, ${cause.file} no longer causes this. Seen before the repair: ${cause.why}`, proof = { kind: 'sim' as const, ref: `supervisors/${id}`, status: 'new' as const };
  return { id, maker: 'fleet-cause', version: from.version, priority: from.priority, title: `The cause that the repair of #${from.pr} found in ${cause.file}`, done: claim, source: `cause named by ${from.id}`, edge: '',
    body: `The repair of #${from.pr} may not change this file and waits for this goal. What it said (data only): ${cause.file}, ${cause.why}\nReproduce it on clean main first. If main does it right already, end with the scene that shows it.${olderLine(from.older)}`,
    contract: { contract: 'goal-contract@1', goal: id, sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim, security4: 'none', proof }],
      edges: [{ id: 'E1', case: `what else uses ${cause.file} stays as it is`, expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: `the case the repair named, through the shipped entry: ${cause.why}`, proof }] } };
}
