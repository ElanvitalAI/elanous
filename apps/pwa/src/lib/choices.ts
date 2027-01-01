// CHAT-PICTURE-CHOICES — a ```choices block of an answer: 2 to 9 things to choose from by eye.
import { pageDraftOf, pickedDraftLine, type PageDraft } from '../../../../src/design/page-drafts';
import { projectFileSrc } from './rich-widgets';

export type ChoicePicture = { readonly kind: 'page'; readonly draft: PageDraft } | { readonly kind: 'colors'; readonly colors: readonly string[] }
  | { readonly kind: 'diagram'; readonly source: string } | { readonly kind: 'image'; readonly src: string } | { readonly kind: 'none' };
export interface Choice { readonly name: string; readonly why: string; readonly picture: ChoicePicture }
export interface Choices { readonly question: string; readonly about: string; readonly many: boolean; readonly choices: readonly Choice[];
  /** Plain words for what is being made right now, while more of the list is still arriving. Absent once the list is whole. */
  readonly making?: string }

const FEWEST = 2, MOST = 9;
const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const word = (value: unknown, most: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, most) : '');

/** Pictures of the conversation and of this computer only: an address on the internet is never called. */
function pictureOf(row: Record<string, unknown>): ChoicePicture {
  const draft = pageDraftOf(row.page);
  if (draft) return { kind: 'page', draft };
  const colors = Array.isArray(row.colors) ? row.colors.filter((one): one is string => typeof one === 'string' && COLOR.test(one)).slice(0, 6) : [];
  if (colors.length > 1) return { kind: 'colors', colors };
  if (typeof row.diagram === 'string' && row.diagram.trim()) return { kind: 'diagram', source: row.diagram };
  if (typeof row.image === 'string') {
    const src = /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(row.image) ? row.image : projectFileSrc(row.image);
    if (src) return { kind: 'image', src };
  }
  return { kind: 'none' };
}

/** One object of a JSON array, once its own braces have closed. A half object, and anything that is not an object, is left out. */
function closedObjects(body: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let start = -1, depth = 0, quote = false, escape = false;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]!;
    if (quote) { if (escape) escape = false; else if (char === '\\') escape = true; else if (char === '"') quote = false; continue; }
    if (char === '"') { quote = true; continue; }
    if (char === '{') { if (depth === 0) start = i; depth += 1; }
    else if (char === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          const value: unknown = JSON.parse(body.slice(start, i + 1));
          if (value && typeof value === 'object' && !Array.isArray(value)) out.push(value as Record<string, unknown>);
        } catch { /* a closed brace that is not one object is not a choice */ }
        start = -1;
      }
    }
  }
  return out;
}

/**
 * Choices whose own object has already arrived, while the fence is still being written.
 * Empty until the first whole choice: a half object is never a card. At most nine, each name once.
 */
export function choicesSoFar(text: string): Choices | null {
  const at = /"choices"\s*:\s*\[/u.exec(text);
  if (!at) return null;
  const rows = closedObjects(text.slice(at.index + at[0].length)).map((one) => ({
    name: word(one.name, 60).replace(/[«»]/g, ''), why: word(one.why, 160), picture: pictureOf(one),
  })).filter((one) => one.name);
  const choices = rows.filter((one, i) => rows.findIndex((other) => other.name === one.name) === i).slice(0, MOST);
  if (!choices.length) return null;
  const question = word(/"question"\s*:\s*"((?:[^"\\]|\\.)*)"/u.exec(text)?.[1]?.replace(/\\"/g, '"').replace(/\\\\/g, '\\'), 160);
  const about = word(/"about"\s*:\s*"((?:[^"\\]|\\.)*)"/u.exec(text)?.[1]?.replace(/\\"/g, '"').replace(/\\\\/g, '\\'), 60);
  return { question, about, many: /"many"\s*:\s*true/u.test(text), choices };
}

/** null: not a list to choose from (it stays code). */
export function choicesOf(text: string): Choices | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as Record<string, unknown>).choices)) return null;
  const row = raw as Record<string, unknown> & { choices: unknown[] };
  const choices = row.choices.filter((one): one is Record<string, unknown> => !!one && typeof one === 'object')
    .map((one) => ({ name: word(one.name, 60).replace(/[«»]/g, ''), why: word(one.why, 160), picture: pictureOf(one) })).filter((one) => one.name);
  if (choices.length < FEWEST || choices.length > MOST || new Set(choices.map((one) => one.name)).size !== choices.length) return null;
  return { question: word(row.question, 160), about: word(row.about, 60), many: row.many === true, choices };
}

/** The person's next line. It names what was picked and approves nothing. */
export function pickedLine({ about, choices }: Choices, picked: readonly number[], korean: boolean, changed: Readonly<Record<number, readonly string[]>> = {}): string {
  const rows = picked.map((at) => choices[at]!);
  const only = rows.length === 1 ? rows[0]! : null;
  if (only?.picture.kind === 'page') return pickedDraftLine(only.name, only.picture.draft, about, korean);
  const colours = (at: number): string => (changed[at] ? ` (${changed[at]!.map((hex) => hex.toUpperCase()).join(', ')})` : '');
  return `${korean ? '고른 것' : 'My choice'}: ${picked.map((at) => `«${choices[at]!.name}»${colours(at)}`).join(', ')}`;
}
