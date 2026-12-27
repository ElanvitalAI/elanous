// CHAT-PAGE-DESIGN-GUIDE — a page made from the chat was drawn from the model's habit alone while 52 design systems and the craft rules lay
// unused. The frame makes the quality, not the model: rules choose one theme, one first screen and a few sections for the ask, the model
// fills them with words, and the app lays the sheet, the colors and the pictures (src/design/page-kit). The chat decides which of the fitting
// ones: two people who type the same line get different pages, and one chat keeps its own.
// Pure over graphs/policies/page-design.yaml.
import { debug } from '../debug/log.js';
import { draftsAsked, PAGE_DRAFTS, pickedDraft } from './page-drafts.js';
import { PAGE_DESIGN } from './page-kit/finish.js';

const policy = PAGE_DESIGN;

/** `seed`: the pictures' own numbers and how they are cut. */
export interface PageLook { readonly subject: string; readonly seed: number; readonly look: string; readonly first: string; readonly pictures: readonly string[]; readonly sections: readonly string[];
  /** None of our drawings shows this subject: the model draws the leading one. */
  readonly own: boolean }

/** An English word is matched whole, also with -s; a Korean one anywhere in the line. */
const has = (line: string, words: readonly string[]): boolean => words.some((word) => /^[\x20-\x7e]+$/.test(word)
  ? new RegExp(`(?:^|[^a-z])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?(?:$|[^a-z])`, 'i').test(line) : line.includes(word));

/** `goal`: the line is already a thing to make, so it may just name it. */
export function asksForPage(ask: string, goal = false): boolean {
  const named = goal && policy.ask.nouns.some((noun) => ask.trim().toLowerCase().endsWith(noun));
  return has(ask, policy.ask.nouns) && (named || has(ask, policy.ask.make)) && !has(ask, policy.ask.not);
}

/** Small and stable: the same words always give the same number. */
function turn(words: string): number {
  let hash = 2166136261;
  for (const char of words.replace(/\s+/g, '')) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  hash = Math.imul(hash ^ (hash >>> 16), 2246822507);
  return (hash ^ (hash >>> 13)) >>> 0;
}

/** `look`: the theme the person chose. `chat`: the conversation (or folder) the page belongs to; without one the ask itself decides. */
export function pageLook(ask: string, look?: string, chat = ''): PageLook {
  const subject = policy.subjects.find((row) => has(ask, row.words));
  const row = subject ?? policy.otherwise;
  const at = turn(chat || ask);
  const of = <T>(rows: readonly T[], step: number): T => rows[Math.floor(at / step) % rows.length]!;
  const named = Object.entries(policy.picture_words).filter(([, words]) => has(ask, words)).map(([id]) => id);
  const picked = pickedDraft(ask);
  const pictures = [...new Set([...(picked ? [picked.picture] : []), ...named, ...row.pictures])];
  if (picked) return { subject: subject?.id ?? 'other', seed: 1 + (at % 9973), look: picked.look, first: picked.first, pictures, sections: row.sections, own: false };
  // pictures that show the very thing asked for lead whenever there are any: a guesthouse does not open with a shop front
  const lead = of(named.length ? named : pictures.slice(0, policy.lead_pictures), 60);
  return {
    subject: subject?.id ?? 'other', seed: 1 + (at % 9973),
    look: look && Object.hasOwn(policy.looks, look) ? look : of(row.looks, 1),
    first: of(row.first, 12),
    pictures: [lead, ...pictures.filter((id) => id !== lead)],
    sections: row.sections, own: row.own_picture === true && !named.length,
  };
}

/** Drafts to choose from: the rules fix what each one looks like, the model writes the words. null: the line does not ask for drafts. */
export function pageDraftsGuide(ask: string, chat = ''): string | null {
  const wanted = draftsAsked(ask);
  if (!wanted) return null;
  const subject = policy.subjects.find((one) => has(ask, one.words));
  const row = subject ?? policy.otherwise;
  const { seed, pictures: led } = pageLook(ask, undefined, chat);
  const firsts = row.first.filter((id, i) => Object.hasOwn(PAGE_DRAFTS.first, id) && row.first.indexOf(id) === i);
  const pictures = led.filter((id) => Object.hasOwn(PAGE_DRAFTS.pictures, id));
  const korean = /[가-힣]/.test(ask);
  const named = subject?.words.find((one) => has(ask, [one]));
  const about = [named, korean ? '홈페이지' : 'website'].filter(Boolean).join(' ');
  const choices = Array.from({ length: wanted }, (_, i) => ({ name: '…', why: '…',
    page: { theme: row.looks[i % row.looks.length]!, first: firsts[i % firsts.length]!, picture: pictures[i % pictures.length]!, seed, title: '…', text: '…', button: '…' } }));
  debug.log('design.page-guide', 'drafts', { subject: subject?.id ?? 'other', wanted, korean });
  return [
    '[Drafts of a page to choose from]',
    'Answer with one short sentence and then ONE fenced ```choices block with exactly this JSON. Replace only each «…», in the language of the request, and keep every other value. The app draws the first screen of each draft; the person presses one and the page is made after that. Do not write a page now.',
    JSON.stringify({ question: '…', about, choices }),
    `- name: 1 to 3 words for its feeling. why: one short sentence, whom it suits. title: the headline, at most ${korean ? policy.letters.ko : policy.letters.other}, what only this place would say and another idea in each draft (not «beauty for you» or «a place in the neighborhood»). text: one sentence. button: 1 to 3 words.`,
    '- No emoji, and nothing made up as a fact: no prices, awards, reviews or numbers of customers.',
  ].join('\n');
}

/** null: the line does not ask for a page. */
export function pageGuide(ask: string, { look, chat, goal = false }: { look?: string; chat?: string; goal?: boolean } = {}): string | null {
  if (!asksForPage(ask, goal)) return null;
  const chosen = pageLook(ask, look, chat);
  const korean = /[가-힣]/.test(ask);
  debug.log('design.page-guide', 'given', { subject: chosen.subject, look: chosen.look, first: chosen.first, picture: chosen.pictures[0], korean });
  const fill = (text: string): string => text.replace('{top}', policy.top).replace('{facts}', policy.facts).replace('{pics}', chosen.pictures.join(', ')).replace('{pic}', chosen.own ? 'own' : chosen.pictures[0]!)
    .replace('{letters}', korean ? policy.letters.ko : policy.letters.other);
  const first = fill(policy.first_screens[chosen.first]!);
  return [
    '[How this page is made: choose, fill, refine]',
    policy.again, ...(pickedDraft(ask) ? ['The person picked this draft of yours: use its headline, its sentence and its button as they stand in the draft.'] : []),
    `Start with exactly: <!doctype html><html lang="${korean ? 'ko' : 'en'}" data-kit="${chosen.look}" data-seed="${chosen.seed}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>…</title></head><body id="top">`,
    ...policy.rules.map((rule) => `- ${fill(rule)}`), ...(chosen.own ? [`- ${policy.own_picture}`] : []),
    'First screen:', ...(chosen.first === 'date' ? [] : [policy.top]), first,
    'Sections:', ...chosen.sections.map((id) => policy.sections[id]!), policy.foot,
  ].join('\n');
}
