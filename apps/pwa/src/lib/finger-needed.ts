// PHONE-YES-NEEDS-THE-FINGER — the server refuses a yes to what cannot be taken back from a page on a phone. This page says so once, in plain words.
import { deviceKind } from './device-kind';
import { phoneSigns } from './phone-finger';

/** A tablet calls itself a computer, so the page says where it is. */
export const whereAsked = (): { on?: 'phone' } => (typeof navigator !== 'undefined' && deviceKind(navigator) === 'phone' ? { on: 'phone' } : {});
export const FINGER_WORDS = 'This cannot be undone, so a page on a phone cannot allow it. Open the notice in the Elanous app, which asks for your finger or code, or answer on the computer.';
/** Inside the phone app, when it cannot sign: never a dead end. */
export const FINGER_HELP_WORDS = 'This needs your finger on this phone. Update the app, or open Settings → Phone in Elanous on the computer and read the QR again. You can also answer on the computer.';
export const FINGER_AGAIN_WORDS = 'The finger check did not count. Press the answer once more.';
/** A yes to what cannot be undone is given on this page: on a computer, or on a phone whose app signs it. */
export const yesIsHere = (): boolean => whereAsked().on !== 'phone' || phoneSigns();
export const FINGER_BOTH_WORDS = 'This question needs to be confirmed for a no as well. Answer in the Elanous app, which asks for your finger or code, or on the computer.';
/** True when the server said so; the person has then read why. */
export function fingerNeeded(cause: unknown): boolean {
  const said = cause instanceof Error ? cause.message : String(cause);
  if (!said.includes('finger-needed')) return false;
  if (said.includes('finger-needed-stopped')) return true; // the person stopped it: nothing to explain
  if (typeof window !== 'undefined' && typeof window.alert === 'function') void import('./screen-words').then(({ isKorean, screenWords }) => window.alert(screenWords(said.includes('finger-needed-again') ? FINGER_AGAIN_WORDS : said.includes('finger-needed-both-ways') ? FINGER_BOTH_WORDS : FINGER_WORDS, isKorean(navigator.language)))); // the callers are plain request files, which must not load the screen
  return true;
}
