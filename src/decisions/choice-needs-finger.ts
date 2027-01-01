// PHONE-YES-NEEDS-THE-FINGER for a decision card: does this choice do or allow what cannot be taken back? The refusal never does, and only the card itself
// says which option that is (`refuses`). On a card without that mark every choice is asked for, and the person is told so.
import { wordsNeedFinger } from '../graph-runner/needs-finger.js';
import { isIrreversible } from './decision-cards.js';
import type { DecisionEntry } from './decision-types.js';

/** Everything a person must read before they sign this choice. */
export const choiceWords = (entry: Pick<DecisionEntry, 'title' | 'scqa' | 'options'>, choice: string): string => {
  const option = entry.options.find((one) => one.key === choice);
  return [entry.title, entry.scqa.s, entry.scqa.c, entry.scqa.q, option && `${option.label} — ${option.consequence}`].filter(Boolean).join('\n');
};

export function choiceNeedsFinger(entry: Pick<DecisionEntry, 'category' | 'title' | 'options'>, choice: string | undefined): false | 'choice' | 'every-choice' {
  const option = entry.options.find((one) => one.key === choice);
  if (option?.refuses || !(isIrreversible(entry) || wordsNeedFinger(entry.title, option?.label, option?.consequence))) return false;
  return entry.options.some((one) => one.refuses) ? 'choice' : 'every-choice';
}
