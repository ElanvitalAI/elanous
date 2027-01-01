// TYPES-NOT-CHECKED-HERE — 12-31: a finished work whose type check was ended at our own time limit was thrown away as a «network fault». It is handed over
// now, and says so. This is the word it says, and the question whether its pull request has its own answer about the types.
import { basename } from 'node:path';
import { indexPregateReceiptDirs, readPregateReceipt } from './index.js';

/** The end of the run (graph terminal detail). */
export const TYPES_NOT_CHECKED_END = 'types not checked here — PR check decides';
/** The line of the capsule's answer to HQ. */
export const TYPES_NOT_CHECKED_LINE = 'CAPSULE_TYPES not-checked';
/** The line in the pull request. */
export const TYPES_NOT_CHECKED_BODY = 'types not checked here: the check of the server that made this work ended at its time limit. It lands only after its own check answered the types.';
export const saysTypesNotChecked = (text: string | null | undefined): boolean => !!text && (text.includes(TYPES_NOT_CHECKED_LINE) || text.includes(TYPES_NOT_CHECKED_BODY));

/** A GREEN receipt of exactly this head whose own type step ended with 0. A receipt that left the types out is no answer. */
export function typesAnswered(seatState: string, pr: number, head: string): boolean {
  return (indexPregateReceiptDirs(seatState, 'PREGATE-GREEN').get(pr) ?? []).some(dir => {
    if (!basename(dir).startsWith(`${pr}-${head.slice(0, 12)}`)) return false; // not-policy: the receipt folders carry twelve digits
    const receipt = readPregateReceipt(dir, { expectedPr: pr });
    return receipt?.head === head && receipt.tscExit === 0;
  });
}
