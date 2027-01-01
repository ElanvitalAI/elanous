// What an app says about itself in the head of its own page: one line of what it does, and the name of its picture. Nothing is made up
// here: an app without a line has none, and its picture then follows its own short name or the microphone it was allowed.

/** The pictures an app may name; the phone has one for each (apps/ios/.../Work/WorkLayout.swift). */
export const INSTANT_APP_ICONS = [
  'translate', 'book', 'cards', 'report', 'listen', 'money', 'timer', 'list', 'music', 'map', 'food', 'calendar',
  'game', 'health', 'photo', 'chart', 'tool', 'mail', 'note', 'weather',
] as const;
export type InstantAppIcon = (typeof INSTANT_APP_ICONS)[number];
export interface InstantAppSays { readonly about?: string; readonly icon?: InstantAppIcon }

/** Words of the short name (always English) that stand for a picture. */
const WORDS: Readonly<Record<string, InstantAppIcon>> = {
  translator: 'translate', interpreter: 'translate', card: 'cards', flashcards: 'cards', quiz: 'cards', words: 'cards', vocabulary: 'cards',
  ledger: 'book', diary: 'book', reading: 'book', reports: 'report', weekly: 'report', listening: 'listen', recorder: 'listen', voice: 'listen',
  budget: 'money', price: 'money', cost: 'money', invoice: 'money', stopwatch: 'timer', clock: 'timer', countdown: 'timer',
  todo: 'list', checklist: 'list', tasks: 'list', recipe: 'food', menu: 'food', schedule: 'calendar', booking: 'calendar', memo: 'note', notes: 'note',
};
const ABOUT_CHARS = 80; // not-policy: one line under a name on a phone

const plain = (text: string): string => text.replace(/&(amp|lt|gt|quot|#39);/gu, (_, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[name]!).replace(/\s+/gu, ' ').trim();

function meta(html: string, name: string): string {
  for (const tag of html.match(/<meta\s[^>]*>/giu) ?? []) {
    const read = (key: string): string => { const found = new RegExp(`\\s${key}=(?:"([^"]*)"|'([^']*)')`, 'iu').exec(tag); return found?.[1] ?? found?.[2] ?? ''; };
    if (read('name').toLowerCase() === name) return plain(read('content'));
  }
  return '';
}

export function instantAppSays(html: string, slug: string, microphone: boolean): InstantAppSays {
  const said = [...meta(html, 'description')];
  const about = said.length > ABOUT_CHARS ? `${said.slice(0, ABOUT_CHARS - 1).join('').trimEnd()}…` : said.join('');
  const known = (word: string): InstantAppIcon | undefined => INSTANT_APP_ICONS.find((one) => one === word);
  const icon = known(meta(html, 'elanous-icon').toLowerCase())
    ?? slug.split('-').map((word) => known(word) ?? (Object.hasOwn(WORDS, word) ? WORDS[word] : undefined)).find(Boolean)
    ?? (microphone ? 'listen' : undefined);
  return { ...(about ? { about } : {}), ...(icon ? { icon } : {}) };
}
