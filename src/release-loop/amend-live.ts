/**
 * A-LIVE-CELL-SAYS-WHAT-IS-SEEN — one more thing the rows door can write: which real run a cell that says «live» asks for.
 *
 * S: a done criterion says «live» or «on a real device» and the contract does not say what has to be seen. C: the judge holds such a cell for
 *    good («real proof unknown»), and the field could be written only with a plain `set --contract`, where nobody says who checked it. A: a writer names the
 *    event and what must be seen, another conversation checks both against the promise and copies the words that they prove. The criterion
 *    and every row stay as they are, «none» is never written here, and the run itself still has to come. `undoRows` puts the old contract back.
 */
import { isDeepStrictEqual } from 'node:util';
import { CliUserError } from '../cli/cli-user-error.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import { liveProofState, loadLiveProofPolicy } from '../kit/requirement-judge/live-proof.js';
import { cellOf, MARK, write } from './amend-rows.js';

export interface AmendLiveInput {
  readonly version: string; readonly id: string;
  /** the contract the writer read; another contract on the board refuses the write */
  readonly expected: GoalContract;
  /** where it runs (a kind of `judging.yaml#live_proof`), what is done there, and what must be seen */
  readonly live: readonly { readonly kind: string; readonly event: string; readonly seen: string }[];
  readonly writer: { readonly brain: string; readonly conversation: string; readonly why: string };
  /** `promise` = the words of the criterion or of a core claim that this run proves, copied word for word */
  readonly checker: { readonly brain: string; readonly conversation: string; readonly why: string; readonly verdict: 'accept' | 'refuse'; readonly promise: string };
}
const flat = (text: string): string => text.replace(/\s+/gu, ' ').trim();

export function amendLive(input: AmendLiveInput, by: string): GoalContract {
  const no = (why: string, next: string): never => { throw new CliUserError(`${input.id}: ${why}`, next); };
  const { writer, checker } = input;
  if (![writer, checker].every(r => r?.brain?.trim() && r.conversation?.trim() && r.why?.trim())) no('a reader has no name, conversation or reason', 'Give brain, conversation and why of both');
  if (writer.conversation.trim() === checker.conversation.trim()) no('the writer and the checker are one conversation', 'Let another conversation check the run against the promise');
  if (checker.verdict !== 'accept') no(`the checker refused the run: ${checker.why.trim()}`, 'Write it again; the contract stays as it is');
  if (!Array.isArray(input.live) || !input.live.length || input.live.some(row => !row.kind?.trim() || !row.event?.trim() || !row.seen?.trim())) no('a run without its place, its event or what must be seen', 'Give kind, event and seen of each run');
  const { item } = cellOf(input.version, input.id), old = item.contract;
  if (!isDeepStrictEqual(old, input.expected)) no('the contract changed after it was read', 'Read it again');
  if (old.live_proof !== undefined) no('it already says which real run it asks for', 'What was asked stays; only a cell that says nothing is decided here');
  if (liveProofState(item).state === 'met') no('nothing in it asks for a real run', 'Only a cell that is held for one is decided here');
  const promise = flat(checker.promise ?? '');
  if (promise.length < 12 || ![item.doneCriterion ?? '', ...old.core.map(r => r.claim)].some(text => flat(text).includes(promise))) no('the checker does not name the words of the promise that this run proves', 'Copy them from the criterion or a core claim, word for word');
  const contract: GoalContract = { ...old, live_proof: input.live.map(row => ({ kind: row.kind.trim(), what: `${flat(row.event)} → ${flat(row.seen)}` })) };
  // The judge's own rule: an unknown place, or a server where a real device is asked for, would leave the cell as undecided as before.
  const next = liveProofState({ ...item, contract }, loadLiveProofPolicy());
  if (next.state !== 'wait' || next.wait !== 'live-proof') no(`this run does not answer what the cell asks: ${next.state === 'wait' ? next.why : 'it would ask for nothing'}`, 'Name a place that the criterion allows');
  return write(input.version, item, contract, by, `${MARK} the real run: ${contract.live_proof === 'none' ? '' : contract.live_proof!.map(p => `${p.kind}: ${p.what}`).join(' · ')} · written by ${writer.brain} (${writer.conversation}): ${writer.why.trim()} · checked by ${checker.brain} (${checker.conversation}) against «${promise}»: ${checker.why.trim()}`);
}
