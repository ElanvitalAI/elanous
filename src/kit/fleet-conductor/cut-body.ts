// CUT-BODY-GOES-ON (12-23). S: a body that runs out of tool calls, turns or its brain, or dies, leaves half of the work in its folder.
// C: its goal was placed again from main, or became a card, and the half was thrown away. Q: who goes on with it? A: the next body, from the
// saved files and with another brain. This file only says which ends were cut; saving, seeding and the choice of a brain are the doors that
// already exist (spot-checkpoint-hq.ts · failed-goal-brain.ts).
// WORK-LEFT-OTHER-BODY (12-23): 28 of 44 subagents and 7 of 25 child harnesses that said «blocked» only had work left; asked again they said
// the same. Such an end is a cut too: the next body has another brain, and after a subagent it is a child harness.
// Observation: event `cut-body-goes-on`. Decision: the cut and the saved head. Recovery: after autopsy.takeover_max the goal becomes a repair item.
import { redactSecretText } from '../../debug/secret-redaction.js';
import { failureHead } from '../../worker/last-answer.js';

export type Cut = 'tool limit' | 'turn or time limit' | 'max turns' | 'continuation cap' | 'wallclock cap' | 'goal timeout' | 'brain limit' | 'body died' | 'gave up' | 'unknown';
const CUTS: readonly (readonly [Cut, RegExp])[] = [
  ['body died', /^body process died: |batch finished without an envelope|\bpod-died\b|graph run printed no terminal|last exit signal\b/i],
  ['tool limit', /tool[- ](?:call[- ])?(?:budget|limit|cap)\b|tool calls? (?:ran|run) out/i],
  ['brain limit', /\bLLM API (?:401|402|403|429|5\d\d)\b|implement-abort=brain-call-failed\b|(?:usage|rate)[- ]limit|quota|brain relay saturated/i],
  ['max turns', /\bmax[- ]turns\b/i],
  ['continuation cap', /continue cap \d+ spent/i],
  ['goal timeout', /goal timeout/i],
  ['wallclock cap', /wallclock-cap/i],
  ['turn or time limit', /\bmax[- ]turns\b|continue cap \d+ spent|wallclock-cap|goal timeout|\bover \d+ min\b/i],
  // the walk around a body asked twice for the same missing line (WRAP-AUTHOR), or
  // the judge of a blocked end found nothing that blocks, or the body ended without its delivery and says it is still at work
  ['gave up', /\bgave up with work left\b|\bbody-wrap: limit reached: [^·\n]* for (?:line-open|self-check)\b|\bCODE validation failed: Error: (?:ENOENT\b[^\n]*\bcode-deliverable\.json\b|Invalid CODE range\b|no new commit\b)/i],
];
/** Ends that are nobody else's to retry: a checked blocker, and an action that was refused. */
const NOT_OURS = /\bblocked on (?:access|decision|other-pr|server)\b|security files changed|changed files could not be judged|repair-diff-refused|permission denied|not permitted|EACCES|EPERM/i;

const RED_AGAIN = /\bred again after a repair: «([^»]*)»/;
/** SAME-RED-TEST-TWICE: the test a body repaired and broke again · null = its end names none. */
export const redTestOf = (summary: string): string | null => RED_AGAIN.exec(failureHead(summary))?.[1] ?? null;

const REASON_MAX = 160; // not-policy: one row of a report, whatever the length of the end
/** The words a cut keeps for its repair: no secret, no terminal control, one line. An end longer than a row keeps only the machine words that
 *  named the cut. null = not cut, or a long end that names nothing. */
export function cutReason(summary: string): string | null {
  const plain = summary.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/(?!\n)[\p{Cc}\p{Cf}]/gu, ' ').replace(/[^\S\n]+/gu, ' ');
  const cut = cutOf(plain);
  if (!cut) return null;
  const text = redactSecretText(failureHead(plain)).replace(/\s+/gu, ' ').trim();
  if (text.length <= REASON_MAX) return text || null;
  return CUTS.find(([name]) => name === cut)?.[1].exec(text)?.[0].slice(0, REASON_MAX) ?? null;
}

/** What cut this body off before its work was done · null = it ended by itself, was refused or is really blocked. */
export function cutOf(summary: string): Cut | null {
  const head = failureHead(summary).split(RED_AGAIN).filter((_, i) => i % 2 === 0).join('red again');   // the name of a test is no refusal
  if (NOT_OURS.test(head)) return null;
  // A missing envelope or an unreadable outcome establishes no cause for the cut.
  if (/^batch finished without an envelope for this goal$|^body process died: remote batch exit \d+ without a usable outcome\b/i.test(head)) return 'unknown';
  // Preserve the established aggregate for bare legacy tokens; complete outcomes retain their specific cause.
  if (/^(?:max[- ]turns|wallclock-cap|over \d+ min)$/i.test(head)) return 'turn or time limit';
  return CUTS.find(([, words]) => words.test(head))?.[0] ?? null;
}
