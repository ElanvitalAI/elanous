// PAGE-KIT — the page as it is shown, saved and published, and the themes a person can turn it to. For the browser and the server.
import { parse } from 'yaml';
import rawPolicy from '../../../graphs/policies/page-design.yaml';
import { layPageKit, pageKitTheme, type PageTheme } from './lay.js';

interface Subject { readonly looks: readonly string[]; readonly first: readonly string[]; readonly pictures: readonly string[]; readonly sections: readonly string[]; readonly own_picture?: boolean }
interface PageDesignPolicy {
  readonly ask: { readonly nouns: readonly string[]; readonly make: readonly string[]; readonly not: readonly string[] };
  readonly subjects: readonly (Subject & { readonly id: string; readonly words: readonly string[] })[];
  readonly otherwise: Subject;
  readonly picture_words: Readonly<Record<string, readonly string[]>>;
  readonly looks: Readonly<Record<string, PageTheme & { readonly name: string; readonly ko: string }>>;
  readonly theme_row: number; readonly lead_pictures: number; readonly again: string; readonly own_picture: string;
  readonly font: string; readonly top: string; readonly facts: string; readonly foot: string;
  readonly first_screens: Readonly<Record<string, string>>; readonly sections: Readonly<Record<string, string>>;
  readonly rules: readonly string[]; readonly letters: { readonly ko: string; readonly other: string };
}
/** The desktop page's build hands the file over as its text (apps/pwa/next.config.ts); everywhere else it arrives parsed. */
export const PAGE_DESIGN = (typeof rawPolicy === 'string' ? parse(rawPolicy) : rawPolicy) as unknown as PageDesignPolicy;

const THEMES: Readonly<Record<string, PageTheme>> = Object.fromEntries(Object.entries(PAGE_DESIGN.looks).map(([id, { name: _name, ko: _ko, ...theme }]) => [id, theme]));

/** A page made with the kit gets its sheet, colors and pictures; any other page is returned as it was. `look`: another theme than its own. */
export function finishPage(html: string, look?: string, brand?: { readonly primary: string; readonly secondary: string }): string {
  if (!brand) return layPageKit(html, THEMES, PAGE_DESIGN.font, look);
  const themes = Object.fromEntries(Object.entries(THEMES).map(([id, theme]) => [id, { ...theme, accent: brand.primary, 'accent-2': brand.secondary }]));
  return layPageKit(html, themes, PAGE_DESIGN.font, look);
}

export interface PageLookChoice { readonly id: string; readonly name: string; readonly ko: string; readonly bg: string; readonly accent: string; readonly second: string }

/** The page's own theme first, then the others, as many as one row holds. Empty: the page was not made with the kit. */
export function pageLookChoices(html: string): readonly PageLookChoice[] {
  const own = pageKitTheme(html);
  if (own === null) return [];
  return Object.entries(PAGE_DESIGN.looks).sort(([a], [b]) => Number(b === own) - Number(a === own)).slice(0, PAGE_DESIGN.theme_row)
    .map(([id, look]) => ({ id, name: look.name, ko: look.ko, bg: look.bg!, accent: look.accent!, second: look['accent-2']! }));
}
