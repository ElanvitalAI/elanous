import { pageDraftOf, pickedDraft } from '../design/page-drafts.js';

/** Only a valid, still-unpicked set of page cards can be revised as cards. */
export function draftEditNote(messages: readonly { readonly role: string; readonly content: unknown }[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const { role, content } = messages[i]!;
    const text = typeof content === 'string' ? content : Array.isArray(content)
      ? content.map((part) => part && typeof part === 'object' && typeof part.text === 'string' ? part.text : '').join('\n') : '';
    if (role === 'user' && pickedDraft(text)) return null;
    if (role !== 'assistant') continue;
    if (/^[ \t]*(`{3,}|~{3,})(?:html-page|elanous-work)\b/m.test(text)) return null;
    const blocks = [...text.matchAll(/^[ \t]*(`{3,}|~{3,})choices[^\n]*\n([\s\S]*?)\n?^[ \t]*\1[ \t]*$/gm)];
    if (!blocks.length) continue;
    try {
      const value: unknown = JSON.parse(blocks.at(-1)![2]!);
      if (!value || typeof value !== 'object' || !Array.isArray((value as { choices?: unknown }).choices)) return null;
      const choices = (value as { choices: unknown[] }).choices;
      if (choices.length < 2 || choices.length > 9 || !choices.every((choice) => choice && typeof choice === 'object' && pageDraftOf((choice as { page?: unknown }).page))) return null;
      return '[Unpicked page drafts] If the person asks to change the drafts, answer with one short sentence and ONE fenced ```choices block containing the complete revised set of page cards. Keep the number of cards and their other details, and apply the requested change to each. Do not merely describe the change. If the person asks something else, answer normally.';
    } catch { return null; }
  }
  return null;
}
