// SHARE-INTO-CHAT-AND-ROOM (내부 문서 `SHARE-INTO-CHAT` §5) — the text a person selected in a terminal, as a thing to send.
// The terminal draws its own selection on a canvas, so the page's `window.getSelection()` never holds it: the terminal is asked.
import type { ShareItem } from './share-into';
import { redactSecretText } from '../../../../src/debug/secret-redaction';
import { SHARED_TEXT_MAX } from '../../../../src/share/shared-thing';

/** What is selected in the terminal inside `cell` · '' = nothing, or no terminal there. */
export function terminalSelection(cell: Element | null | undefined): string {
  const host = cell?.querySelector('[data-xterm-host]') as (Element & { __elanousTerm?: { getSelection(): string } }) | null | undefined;
  const text = host?.__elanousTerm?.getSelection() ?? '';
  return text.trim() ? text : '';
}

/** The selection as one thing for the «where to?» window: the terminal's name and the first words, so the person sees what goes.
 *  Longer than a card holds, it goes along as a text file. Keys are taken out of the title and the file (the card does its own text). */
export function selectionItem(name: string, text: string): ShareItem {
  const first = redactSecretText(text).split('\n').map((row) => row.trim()).find(Boolean) ?? '';
  const title = `${name}: ${first.length > 60 ? `${first.slice(0, 59)}…` : first}`;
  if (text.length <= SHARED_TEXT_MAX) return { kind: 'text', title, text };
  return { kind: 'file', title, file: new File([redactSecretText(text)], 'terminal.txt', { type: 'text/plain' }) };
}
