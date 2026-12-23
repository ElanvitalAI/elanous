// Office web forms (approval, board, attendance) that a browser task fills in from a saved recipe.
// A person saves which page is which form (`eln browser form-site`). The task fills the fields in the real browser page and
// stops there: the person checks the form and sends it. No sign-in, no send button and no page text pass through here.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BrowserAttempt, BrowserTaskEffects } from './browser-escalation.js';

/** Each form and the values it needs. */
export const OFFICE_FORMS = {
  approval: ['requestId', 'decision'],
  board: ['title', 'body'],
  attendance: ['status', 'note'],
} as const;
export type OfficeForm = keyof typeof OFFICE_FORMS;

interface SavedSite { form: OfficeForm; fields?: Record<string, string> }
/** `places` = where the field is: the saved place, then its form name, which often outlives a new layout. */
export interface OfficeFormRecipe { form: OfficeForm; fields: { key: string; places: [string, string] }[] }

const sitesFile = (root: string) => join(root, 'recipes', 'office-sites.json');

/** The page a recipe is for: the address without its query. Sign-in details in an address are refused. */
function pageOf(address: string): string {
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Use the https address of the form.');
  return url.origin + url.pathname;
}

export function officeSites(root: string): Record<string, SavedSite> {
  if (!existsSync(sitesFile(root))) return {};
  const saved = JSON.parse(readFileSync(sitesFile(root), 'utf8')) as { version?: unknown; sites?: Record<string, SavedSite> };
  if (saved.version !== 1 || !saved.sites || Object.values(saved.sites).some(site => !Object.hasOwn(OFFICE_FORMS, site?.form))) {
    throw new Error(`Saved form sites cannot be read: ${sitesFile(root)}`);
  }
  return saved.sites;
}

/** `form` = null forgets the page. */
export function saveOfficeSite(root: string, address: string, form: string | null, fields: Record<string, string> = {}): string {
  const page = pageOf(address);
  const { [page]: _old, ...sites } = officeSites(root);
  if (form !== null) {
    if (!Object.hasOwn(OFFICE_FORMS, form)) throw new Error(`Choose a form: ${Object.keys(OFFICE_FORMS).join(', ')}.`);
    const keys: readonly string[] = OFFICE_FORMS[form as OfficeForm];
    if (Object.entries(fields).some(([key, selector]) => !keys.includes(key) || !selector.trim())) throw new Error(`Fields of ${form}: ${keys.join(', ')}.`);
    sites[page] = { form: form as OfficeForm, ...(Object.keys(fields).length ? { fields } : {}) };
  }
  const file = sitesFile(root);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.new`, JSON.stringify({ version: 1, sites }, null, 2), { mode: 0o600 });
  chmodSync(`${file}.new`, 0o600);
  renameSync(`${file}.new`, file);
  return page;
}

export function officeRecipeFor(root: string, address: string): OfficeFormRecipe | null {
  const sites = officeSites(root);
  let page: string;
  try { page = pageOf(address); } catch { return null; }
  if (!Object.hasOwn(sites, page)) return null;
  const { form, fields } = sites[page]!;
  return { form, fields: OFFICE_FORMS[form].map(key => ({ key, places: [fields?.[key] ?? `[data-el="${key}"]`, `[name="${key}"]`] })) };
}

type Act = (action: 'type', args: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** The ladder's recipe and its one repair. Both go on from the first field that is still empty. */
export function officeFormEffects(recipe: OfficeFormRecipe, values: Record<string, string>, act: Act): { effects: BrowserTaskEffects; filled: string[] } {
  const filled: string[] = [];
  const fill = async (order: readonly (0 | 1)[]): Promise<BrowserAttempt> => {
    for (const { key, places } of recipe.fields.slice(filled.length)) {
      let done = false;
      for (const place of order) {
        const out = await act('type', { selector: places[place], text: values[key], clear: true });
        if (out.ok === true && !out.handoff && !out.signIn) { done = true; break; }
        const missing = Array.isArray(out.tried) && out.tried.some((t: { code?: unknown }) => t.code === 'not-found');
        if (!missing) return { status: 'blocked', ask: `Elanous stopped at «${key}». Nothing was sent. Finish the form yourself.` };
      }
      if (!done) return order.length > 1
        ? { status: 'blocked', ask: `This page has no field for «${key}». Nothing was sent. Finish the form yourself.` }
        : { status: 'retryable' };
      filled.push(key);
    }
    return { status: 'blocked', ask: 'The form is filled in and nothing was sent. Check it, then send it yourself.' };
  };
  return {
    filled,
    effects: { recipe: { replay: () => fill([0]), selfHeal: () => fill([1, 0]) }, explore: async () => ({ status: 'blocked' }) },
  };
}
