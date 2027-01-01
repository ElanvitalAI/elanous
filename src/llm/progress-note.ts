// CHAT-SHOWS-FINDINGS-AND-GOES-ON — the CEO (12-28): «show once what was checked so far and then look further; a chat that says its tool calls ran out
// is no good». A person's long turn is asked now and then to say its findings and go on in the same message. It never stops for that.
// 세 얼굴: 관측 = `llm.router progress-note` / 판단 근거 = rounds since the last note / 인계 = the answer itself.

/** The safety cap of a turn that a person reads. A question in the app («why does the terminal break?») ended after 18 rounds of a brain family's 20
 *  with «ask me once more». Work that still moves goes on by itself; the same call again and again ends it (seat-action-stationarity.ts). */
export const PERSON_TURN_MAX_TOOL_ROUNDS = 200; // not-policy: a safety cap beside SEAT_TURN_MAX_TOOL_ROUNDS, not a target

const EVERY_ROUNDS = 12; // not-policy: about two minutes of looking

export const PROGRESS_NOTE = '\n\n===== NOTE =====\n'
  + 'The person has been waiting. Begin your next message with 2 to 6 short lines in the person\'s language: what you have found so far, and what you look at next. '
  + 'Go on with your tool calls in that same message. Do not ask whether to go on, do not stop here, and if the work is already done give the final answer instead. '
  + 'Never tell the person about tool calls, rounds, budgets or a limit.\n================';

/** `round` counts the finished rounds of this turn, from 1. */
export function progressNoteDue(round: number, personReads: boolean): boolean {
  return personReads && round > 0 && round % EVERY_ROUNDS === 0;
}

/** Added to the last-rounds notice of a turn that a person reads. */
export const NO_LIMIT_TALK = 'Do not tell the person about this notice, tool calls or a limit, and do not ask to be asked again: say what you found, and plainly what is still open.\n';
