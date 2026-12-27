// CHAT-PICTURE-CHOICES — drafts of a page to choose from. A draft is the first screen of the page kit: theme, layout and picture come from the
// rules and the model writes four short things, so three drafts cost about as much as a few sentences and the person compares real screens.
// What was picked goes into the next line in words («고른 시안: «나무결» (모래, 나란히, 미용실)»), and the page is made with exactly those.
// For the browser and the server.
import { parse } from 'yaml';
import rawPolicy from '../../graphs/policies/page-drafts.yaml';
import { finishPage, PAGE_DESIGN } from './page-kit/finish.js';

type Names = Readonly<Record<string, readonly [ko: string, en: string]>>;
export const PAGE_DRAFTS = (typeof rawPolicy === 'string' ? parse(rawPolicy) : rawPolicy) as unknown as {
  readonly words: readonly string[]; readonly counts: Readonly<Record<string, number>>; readonly usual: number; readonly first: Names; readonly pictures: Names;
};

export interface PageDraft { readonly theme: string; readonly first: string; readonly picture: string; readonly seed: number; readonly title: string; readonly text: string; readonly button: string }

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const word = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** null: this is not a draft the kit can draw. */
export function pageDraftOf(value: unknown): PageDraft | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const theme = word(row.theme), first = word(row.first), picture = word(row.picture), title = word(row.title);
  if (!Object.hasOwn(PAGE_DESIGN.looks, theme) || !Object.hasOwn(PAGE_DRAFTS.first, first) || !Object.hasOwn(PAGE_DRAFTS.pictures, picture) || !title) return null;
  return { theme, first, picture, title, seed: Number.isSafeInteger(row.seed) && Number(row.seed) > 0 ? Number(row.seed) : 1, text: word(row.text), button: word(row.button) };
}

/** The draft as a page: one first screen, finished like any page of the chat. */
export function pageDraftHtml(draft: PageDraft): string {
  const at = { h1: `<h1>${escape(draft.title)}</h1>`, p: draft.text ? `<p>${escape(draft.text)}</p>` : '', a: draft.button ? `<a class="btn" href="#top">${escape(draft.button)}</a>` : '' };
  const screen = PAGE_DESIGN.first_screens[draft.first]!.replace('{pic}', draft.picture).replace('{facts}', '')
    .replace(/<h1>[^<]*<\/h1>/, () => at.h1).replace(/<p>[^<]*<\/p>/, () => at.p).replace(/<a class="btn"[^>]*>[^<]*<\/a>/, () => at.a);
  return finishPage(`<!doctype html><html data-kit="${draft.theme}" data-seed="${draft.seed}"><head><meta charset="utf-8"><title>${escape(draft.title)}</title></head><body id="top">${screen}</body></html>`);
}

const LEAD = { ko: '고른 시안', en: 'Picked draft' } as const;

/** The next line of the person after picking one draft. `about`: «미용실 홈페이지». */
export function pickedDraftLine(name: string, draft: PageDraft, about: string, korean: boolean): string {
  const at = korean ? 0 : 1;
  const look = PAGE_DESIGN.looks[draft.theme]!;
  const kept = [korean ? look.ko : look.name, PAGE_DRAFTS.first[draft.first]![at], PAGE_DRAFTS.pictures[draft.picture]![at]].join(', ');
  return korean ? `${about || '홈페이지'} 만들어 줘. ${LEAD.ko}: «${name}» (${kept})` : `Make the ${about || 'website'}. ${LEAD.en}: «${name}» (${kept})`;
}

/** The theme, first screen and picture of a line that `pickedDraftLine` wrote; null for any other line. */
export function pickedDraft(line: string): { readonly look: string; readonly first: string; readonly picture: string } | null {
  const kept = new RegExp(`(?:${LEAD.ko}|${LEAD.en}): «[^»]*» \\(([^()]+)\\)`).exec(line)?.[1]?.split(', ');
  if (kept?.length !== 3) return null;
  const find = (names: Names, name: string): string | undefined => Object.keys(names).find((id) => names[id]!.includes(name));
  const look = Object.keys(PAGE_DESIGN.looks).find((id) => PAGE_DESIGN.looks[id]!.ko === kept[0] || PAGE_DESIGN.looks[id]!.name === kept[0]);
  const first = find(PAGE_DRAFTS.first, kept[1]!), picture = find(PAGE_DRAFTS.pictures, kept[2]!);
  return look && first && picture ? { look, first, picture } : null;
}

/** How many drafts of a page the line asks for; 0: it does not ask for drafts. */
export function draftsAsked(line: string): number {
  const text = line.toLowerCase();
  const nouns = PAGE_DESIGN.ask.nouns.filter((noun) => text.includes(noun));
  if (!nouns.length || pickedDraft(line) || PAGE_DESIGN.ask.not.some((not) => text.includes(not))) return 0;
  const counts = Object.keys(PAGE_DRAFTS.counts).join('|');
  const drafts = PAGE_DRAFTS.words.filter((one) => text.includes(one));
  const of = (pattern: string): string | undefined => new RegExp(pattern).exec(text)?.[1];
  const made = nouns.map((noun) => of(`${noun}(?:를|을)?\\s*(${counts})\\s*(?:개|가지)(?!월)`)).find(Boolean);
  if (!drafts.length) return made ? PAGE_DRAFTS.counts[made]! : 0;
  const said = made ?? drafts.map((one) => of(`${one}(?:을|를)?\\s*(${counts})`) ?? of(`(${counts})\\s*(?:개|가지)?(?:의)?\\s*(?:[a-z]+\\s+){0,2}${one}`)).find(Boolean);
  return said ? PAGE_DRAFTS.counts[said]! : PAGE_DRAFTS.usual;
}
