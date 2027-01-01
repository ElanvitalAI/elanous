// The composer shows no snippet button (12-28); words saved earlier still open with Tab.
const PREFIX = 'elanous.chat.snippet.v1:';
const WORD = /^\S{1,40}$/u;

/** Each shortcut is its own atomic localStorage record, rather than a shared read-modify-write list. */
export function snippetKey(word: string): string { return PREFIX + word; }
export function validSnippetWord(word: string): boolean { return WORD.test(word); }

/** The day and the clock of who presses, not of the computer that keeps the texts: they may be in two time zones. */
export function stampOf(date: Date): { date: string; time: string } {
  return { date: [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'),
    time: [String(date.getHours()).padStart(2, '0'), String(date.getMinutes()).padStart(2, '0')].join(':') };
}

/** Expand only explicit tokens, without interpreting text supplied by the clipboard. */
export function expandSnippet(template: string, date: Date, clipboard: string): { text: string; cursor: number } {
  const { date: day, time } = stampOf(date);
  let text = '';
  let cursor: number | undefined;
  let index = 0;
  for (const match of template.matchAll(/\{\{(date|time|clipboard|cursor)\}\}/g)) {
    text += template.slice(index, match.index);
    if (match[1] === 'date') text += day;
    else if (match[1] === 'time') text += time;
    else if (match[1] === 'clipboard') text += clipboard;
    else if (cursor === undefined) cursor = text.length;
    index = match.index! + match[0].length;
  }
  text += template.slice(index);
  return { text, cursor: cursor ?? text.length };
}

export function snippetWord(input: string, caret: number): { word: string; start: number } | null {
  const match = /(?:^|\s)(\S{1,40})$/u.exec(input.slice(0, caret));
  return match ? { word: match[1]!, start: caret - match[1]!.length } : null;
}

export function findSnippet(input: string, caret: number, storage: Pick<Storage, 'getItem'>): { start: number; template: string } | null {
  const match = snippetWord(input, caret);
  if (!match) return null;
  const word = match.word;
  const template = storage.getItem(snippetKey(word));
  return template === null ? null : { start: caret - word.length, template };
}

export interface SharedText { readonly word: string; readonly text: string }
/** The text of the computer first, else the one this browser kept before there was a computer to ask. `own`: it stands only here. */
export function snippetAt(input: string, caret: number, shared: readonly SharedText[] | null, storage: Pick<Storage, 'getItem'>): { word: string; start: number; template: string; from: 'computer' | 'own' } | null {
  const at = snippetWord(input, caret), row = at && shared?.find(one => one.word === at.word);
  if (!at) return null;
  if (row) return { ...at, template: row.text, from: 'computer' };
  const own = findSnippet(input, caret, storage);
  return own && { ...at, template: own.template, from: 'own' };
}

const offeredKey = (word: string): string => `elanous.chat.snippet-offered.v1:${word}`;
export const moveOffered = (word: string, storage: Pick<Storage, 'getItem'>): boolean => storage.getItem(offeredKey(word)) !== null;
export const noteOffered = (word: string, storage: Pick<Storage, 'setItem'>): void => storage.setItem(offeredKey(word), '1');
