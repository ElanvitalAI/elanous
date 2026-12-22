// DESKTOP-UTILITIES-MENU — the desktop's unit services (Absorb · Notes · …) as declared manifests in ONE registry
// (graphs/policies/desktop-utilities.yaml). This file checks the registry's shape and answers the questions every
// surface asks: which utilities are shown, what the rail / ⌘K palette / application menu list, and whether a utility is
// ready or still has a setup step. No React, no Electron, no I/O: the PWA shell, the Electron menu, the daemon and the
// sim scene DESKTOP-UTILITY-ADD all call it.
import type { DesktopMenuRequirement } from './desktop-menu-tree';

/** Built-in views the /utility page can render. A manifest may instead point at an existing app route. */
// `stock` (DESKTOP-DEFAULT-HOME-GENERIC): the stock indicators view moved off the general home into an opt-in utility.
export const UTILITY_VIEWS = ['absorb', 'notes', 'stock', 'fleet'] as const;
export type UtilityView = typeof UTILITY_VIEWS[number];

/** Icon words a manifest may use (the PWA maps each to one icon). */
export const UTILITY_ICONS = ['inbox', 'notebook', 'folder', 'globe', 'sparkles', 'wrench', 'file-text', 'mic'] as const;
export type UtilityIcon = typeof UTILITY_ICONS[number];

export type UtilityEntry = { readonly view: UtilityView } | { readonly route: `/${string}` };

export type UtilityNeed =
  | { readonly kind: 'daemon' }
  | { readonly kind: 'folder'; readonly key: string; readonly label: string; readonly hint: string };

export interface UtilityManifest {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly icon: UtilityIcon;
  readonly entry: UtilityEntry;
  readonly needs: readonly UtilityNeed[];
  /** A daemon GET path that must answer 2xx for the utility to be ready. */
  readonly check: `/${string}` | null;
  readonly visible: boolean;
  readonly requires: readonly DesktopMenuRequirement[];
}

export interface NotesLimits {
  readonly listMax: number;
  readonly resultsMax: number;
  readonly searchFileBytesMax: number;
  readonly searchTotalBytesMax: number;
  readonly noteBytesMax: number;
  /** DESKTOP-NOTE-MARKDOWN-PREVIEW — pictures a note shows: the biggest served, and the extensions served (lower-case). */
  readonly assetBytesMax: number;
  readonly assetExtensions: readonly string[];
}

export interface DesktopUtilities {
  readonly sectionLabel: string;
  readonly utilities: readonly UtilityManifest[];
  readonly notes: NotesLimits;
}

const fail = (field: string, why: string): never => {
  throw new Error(`desktop-utilities registry: ${field} ${why}`);
};
const record = (value: unknown, field: string): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(field, 'must be a mapping');
const text = (value: unknown, field: string): string =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : fail(field, 'must be a non-empty string');
const list = (value: unknown, field: string): unknown[] => Array.isArray(value) ? value : fail(field, 'must be a list');
const path = (value: unknown, field: string): `/${string}` => {
  const p = text(value, field);
  return p.startsWith('/') ? p as `/${string}` : fail(field, 'must start with /');
};
const ID_RE = /^[a-z][a-z0-9-]{0,40}$/;
const REQUIREMENTS: ReadonlySet<string> = new Set(['advanced', 'enterprise']);

function need(raw: unknown, field: string): UtilityNeed {
  if (raw === 'daemon') return { kind: 'daemon' };
  const doc = record(raw, field);
  if (doc.folder === undefined) fail(field, 'must be «daemon» or { folder, label, hint }');
  const key = text(doc.folder, `${field}.folder`);
  if (!ID_RE.test(key)) fail(`${field}.folder`, 'must be lower-case letters, digits and dashes');
  return { kind: 'folder', key, label: text(doc.label, `${field}.label`), hint: text(doc.hint, `${field}.hint`) };
}

function manifest(raw: unknown, field: string): UtilityManifest {
  const doc = record(raw, field);
  const id = text(doc.id, `${field}.id`);
  if (!ID_RE.test(id)) fail(`${field}.id`, 'must be lower-case letters, digits and dashes');
  const icon = text(doc.icon, `${field}.icon`);
  if (!(UTILITY_ICONS as readonly string[]).includes(icon)) fail(`${field}.icon`, `«${icon}» is not one of ${UTILITY_ICONS.join(', ')}`);
  const entryDoc = record(doc.entry, `${field}.entry`);
  let entry: UtilityEntry;
  if (entryDoc.view !== undefined && entryDoc.route === undefined) {
    const view = text(entryDoc.view, `${field}.entry.view`);
    if (!(UTILITY_VIEWS as readonly string[]).includes(view)) fail(`${field}.entry.view`, `«${view}» is not a built-in view (${UTILITY_VIEWS.join(', ')})`);
    entry = { view: view as UtilityView };
  } else if (entryDoc.route !== undefined && entryDoc.view === undefined) {
    entry = { route: path(entryDoc.route, `${field}.entry.route`) };
  } else {
    return fail(`${field}.entry`, 'must name exactly one of view or route');
  }
  const needs = list(doc.needs ?? [], `${field}.needs`).map((item, index) => need(item, `${field}.needs[${index}]`));
  if (typeof doc.visible !== 'boolean') fail(`${field}.visible`, 'must be true or false');
  const requires = list(doc.requires ?? [], `${field}.requires`).map((word, index) => {
    const value = text(word, `${field}.requires[${index}]`);
    return REQUIREMENTS.has(value) ? value as DesktopMenuRequirement : fail(`${field}.requires[${index}]`, `«${value}» is not a known requirement`);
  });
  // Hidden is not deleted (same rule as the menu tree): an unverified utility must come back with the advanced toggle.
  if (doc.visible === false && !requires.includes('advanced')) fail(`${field} (${id})`, 'is hidden but does not list «advanced», so nothing could reveal it');
  return {
    id,
    title: text(doc.title, `${field}.title`),
    summary: text(doc.summary, `${field}.summary`),
    icon: icon as UtilityIcon,
    entry,
    needs,
    check: doc.check === undefined || doc.check === null ? null : path(doc.check, `${field}.check`),
    visible: doc.visible as boolean,
    requires,
  };
}

function extensions(raw: unknown, field: string): string[] {
  const items = list(raw, field);
  if (items.length === 0) fail(field, 'must not be empty');
  return items.map((one, index) => (typeof one === 'string' && /^[a-z0-9]+$/.test(one) ? one : fail(`${field}[${index}]`, 'must be a lower-case extension without a dot')));
}

/** The registry as the bundler hands it over, already parsed (the PWA parses webpack's text first). */
export function parseDesktopUtilities(raw: unknown): DesktopUtilities {
  const doc = record(raw, 'document');
  if (doc.version !== 1) fail('version', 'must be 1');
  const section = record(doc.section, 'section');
  const utilities = list(doc.utilities, 'utilities').map((item, index) => manifest(item, `utilities[${index}]`));
  const seen = new Set<string>();
  for (const item of utilities) {
    if (seen.has(item.id)) fail('utilities', `repeats the id «${item.id}»`);
    seen.add(item.id);
  }
  const notes = record(doc.notes, 'notes');
  const count = (key: string): number => {
    const value = notes[key];
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fail(`notes.${key}`, 'must be a positive whole number');
  };
  return {
    sectionLabel: text(section.label, 'section.label'),
    utilities,
    notes: {
      listMax: count('list_max'),
      resultsMax: count('results_max'),
      searchFileBytesMax: count('search_file_bytes_max'),
      searchTotalBytesMax: count('search_total_bytes_max'),
      noteBytesMax: count('note_bytes_max'),
      assetBytesMax: count('asset_bytes_max'),
      assetExtensions: extensions(notes.asset_extensions, 'notes.asset_extensions'),
    },
  };
}

export interface UtilityViewer {
  readonly advanced: boolean;
  readonly enterprise?: boolean;
}

/** Shown = visible to a normal user (or revealed by advanced/enterprise). */
export function utilityShown(item: UtilityManifest, viewer: UtilityViewer): boolean {
  if (item.visible) return true;
  return item.requires.some((word) => (word === 'advanced' ? viewer.advanced : viewer.enterprise === true));
}

export function shownUtilities(registry: DesktopUtilities, viewer: UtilityViewer): UtilityManifest[] {
  return registry.utilities.filter((item) => utilityShown(item, viewer));
}

/** Where a utility opens: its page (built-in view) or the app route it names. */
export function utilityHref(item: UtilityManifest): `/${string}` {
  return 'view' in item.entry ? `/utility/?id=${encodeURIComponent(item.id)}` as `/${string}` : item.entry.route;
}

/** What the person sees right now: the first unmet need as one setup step, or ready. */
export type UtilityState =
  | { readonly kind: 'ready' }
  | { readonly kind: 'setup'; readonly need: UtilityNeed; readonly title: string; readonly body: string; readonly action: string };

export interface UtilityFacts {
  /** The daemon answered (and the manifest's check, when it has one, answered 2xx). */
  readonly daemonUp: boolean;
  readonly checkOk: boolean;
  /** Picked folders on this device, by key. */
  readonly folders: Readonly<Record<string, string | undefined>>;
}

export function utilityState(item: UtilityManifest, facts: UtilityFacts): UtilityState {
  for (const n of item.needs) {
    if (n.kind === 'daemon' && !facts.daemonUp) {
      return { kind: 'setup', need: n, title: 'Start Elanous', body: `${item.title} needs Elanous running on this computer.`, action: 'Check again' };
    }
    if (n.kind === 'folder' && !facts.folders[n.key]) {
      return { kind: 'setup', need: n, title: `Choose your ${n.label.toLowerCase()}`, body: n.hint, action: `Choose ${n.label.toLowerCase()}` };
    }
  }
  if (item.check && facts.daemonUp && !facts.checkOk) {
    return { kind: 'setup', need: { kind: 'daemon' }, title: `${item.title} is not available yet`, body: `This Elanous does not offer ${item.title} yet. Update Elanous, then check again.`, action: 'Check again' };
  }
  return { kind: 'ready' };
}

/** ⌘K palette rows — one per shown utility. */
export function utilityCommandItems(registry: DesktopUtilities, viewer: UtilityViewer): Array<{ label: string; href: string; kind: 'utility' }> {
  return shownUtilities(registry, viewer).map((item) => ({ label: item.title, href: utilityHref(item), kind: 'utility' as const }));
}

/** The Electron application menu's «Utilities» submenu — label + app path. */
export function utilityMenuRoutes(registry: DesktopUtilities, viewer: UtilityViewer): Array<{ label: string; path: `/app${string}` }> {
  return shownUtilities(registry, viewer).map((item) => ({ label: item.title, path: `/app${utilityHref(item)}` as `/app${string}` }));
}
