// DESKTOP-MENU-TREE-V1 — what the desktop app shows: the left rail, the application menu, pieces of the window chrome and
// the Chats tree (conversations grouped by project · an Apps slot under a project that has an app · operational sessions
// hidden). The lists live in graphs/policies/desktop-menu-tree.yaml; this file only checks their shape and answers
// «is this shown». No React, no Electron: the PWA shell and the Electron menu both call it.

import { parse } from 'yaml';
import homePolicy from '../../graphs/policies/desktop-home.yaml';

export type DesktopMenuRequirement = 'advanced' | 'enterprise' | 'project.deploys_to';
const REQUIREMENTS: ReadonlySet<string> = new Set<DesktopMenuRequirement>(['advanced', 'enterprise', 'project.deploys_to']);
/** Words that bring a hidden entry back — any one is enough (ROOMS-PWA-VIEW: Rooms = enterprise member or advanced). */
const REVEAL_WORDS: ReadonlySet<DesktopMenuRequirement> = new Set<DesktopMenuRequirement>(['advanced', 'enterprise']);

export interface DesktopMenuEntry {
  readonly id: string;
  readonly label: string;
  readonly visible: boolean;
  readonly requires: readonly DesktopMenuRequirement[];
}
/** DESKTOP-BROWSER-RAIL — a rail item that does something on the cells page instead of being a screen of its own. */
export type DesktopRailAction = 'open-browser';
const RAIL_ACTIONS: ReadonlySet<string> = new Set<DesktopRailAction>(['open-browser']);
export interface DesktopRailEntry extends DesktopMenuEntry {
  /** A screen: its route. An action item: the page it acts on (the page that draws the cells). */
  readonly route: `/${string}`;
  readonly position: 'top' | 'bottom';
  /** Present on an action item (not a screen): what clicking it does. */
  readonly action?: DesktopRailAction;
  /** The keyboard shortcut shown next to the item (display text, e.g. «⌘⇧B»). */
  readonly shortcut?: string;
  /** The icon name the rail draws (an action item has no screen icon to borrow). */
  readonly icon?: string;
  /** DESKTOP-RAIL-EMOJI-MENU — the glyph the rail draws in place of an icon. */
  readonly emoji?: string;
  /** Drawn, greyed and inert on the rail (a click or Enter does nothing); the route itself stays reachable. */
  readonly disabled?: boolean;
  /** An older destination kept inside a top rail item (its id) — listed under it, never its own rail row. */
  readonly inside?: string;
  /** CHAT-OPENS-EVERY-SCREEN — a hidden screen a person can still open by asking in the chat. */
  readonly byWords?: boolean;
  /** CLOSE-ASKS-WHEN-UNSURE — who reports an edit that is not saved: the text watch every screen has, or the screen itself too. */
  readonly edits?: 'text' | 'own';
}
export interface DesktopAppMenuEntry extends DesktopMenuEntry {
  readonly route: `/${string}`;
  readonly accelerator: string;
}
export interface DesktopMenuTree {
  /** The route the desktop window opens on (DESKTOP-HOME-FIRST-SCREEN) — one of the rail routes. */
  readonly defaultRoute: `/${string}`;
  readonly rail: readonly DesktopRailEntry[];
  readonly menu: readonly DesktopAppMenuEntry[];
  readonly chrome: readonly DesktopMenuEntry[];
  readonly home: {
    readonly needsYouMax: number;
    readonly workingMax: number;
    readonly lowSubscriptionPercent: number;
    readonly routeRecentMs: number;
    readonly projectActiveMs: number;
  };
  readonly chats: {
    readonly groupBy: 'project';
    readonly noProjectLabel: string;
    readonly appsSlot: DesktopMenuEntry & { readonly route: `/${string}` };
    readonly operational: DesktopMenuEntry & { readonly patterns: readonly RegExp[]; readonly programBriefs: readonly RegExp[] };
  };
}

/** What holds right now for the viewer. `projectDeploysTo` is asked only for the Apps slot of one project. */
export interface DesktopMenuContext {
  readonly advanced: boolean;
  /** The viewer belongs to an enterprise space (org). */
  readonly enterprise?: boolean;
  readonly projectDeploysTo?: boolean;
}

const fail = (field: string, why: string): never => {
  throw new Error(`desktop-menu-tree policy: ${field} ${why}`);
};
const record = (value: unknown, field: string): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(field, 'must be a mapping');
const bundledHome = record(typeof homePolicy === 'string' ? parse(homePolicy) : homePolicy, 'home policy').home;

const text = (value: unknown, field: string): string =>
  typeof value === 'string' && value.trim() !== '' ? value : fail(field, 'must be a non-empty string');
const route = (value: unknown, field: string): `/${string}` => {
  const path = text(value, field);
  return path.startsWith('/') ? path as `/${string}` : fail(field, 'must start with /');
};
const list = (value: unknown, field: string): unknown[] => Array.isArray(value) ? value : fail(field, 'must be a list');

function entry(raw: unknown, field: string): DesktopMenuEntry {
  const doc = record(raw, field);
  const id = text(doc.id, `${field}.id`);
  if (typeof doc.visible !== 'boolean') fail(`${field}.visible`, 'must be true or false');
  const requires = list(doc.requires ?? [], `${field}.requires`).map((word, index) => {
    const value = text(word, `${field}.requires[${index}]`);
    return REQUIREMENTS.has(value) ? value as DesktopMenuRequirement : fail(`${field}.requires[${index}]`, `«${value}» is not a known requirement`);
  });
  // Hidden is not deleted: whatever a normal user does not see must come back with the advanced toggle.
  if (doc.visible === false && !requires.includes('advanced')) fail(`${field} (${id})`, 'is hidden but does not list «advanced», so nothing could reveal it');
  return { id, label: text(doc.label, `${field}.label`), visible: doc.visible as boolean, requires };
}

function uniqueIds<T extends { id: string }>(entries: readonly T[], field: string): readonly T[] {
  const seen = new Set<string>();
  for (const item of entries) {
    if (seen.has(item.id)) fail(field, `repeats the id «${item.id}»`);
    seen.add(item.id);
  }
  return entries;
}

/** The policy as the bundler hands it over, already parsed (the PWA parses webpack's text first). */
export function parseDesktopMenuTree(raw: unknown): DesktopMenuTree {
  const doc = record(raw, 'document');
  if (doc.version !== 1) fail('version', 'must be 1');
  const rail = uniqueIds(list(doc.rail, 'rail').map((item, index) => {
    const field = `rail[${index}]`;
    const position = record(item, field).position ?? 'top';
    if (position !== 'top' && position !== 'bottom') fail(`${field}.position`, 'must be top or bottom');
    const doc = record(item, field);
    const action = doc.action === undefined ? undefined
      : RAIL_ACTIONS.has(String(doc.action)) ? doc.action as DesktopRailAction : fail(`${field}.action`, `«${String(doc.action)}» is not a known rail action`);
    return {
      ...entry(item, field), route: route(doc.route, `${field}.route`), position: position as 'top' | 'bottom',
      ...(action ? { action } : {}),
      ...(doc.shortcut !== undefined ? { shortcut: text(doc.shortcut, `${field}.shortcut`) } : {}),
      ...(doc.icon !== undefined ? { icon: text(doc.icon, `${field}.icon`) } : {}),
      ...(doc.emoji !== undefined ? { emoji: text(doc.emoji, `${field}.emoji`) } : {}),
      ...(doc.disabled !== undefined ? { disabled: typeof doc.disabled === 'boolean' ? doc.disabled : fail(`${field}.disabled`, 'must be true or false') } : {}),
      ...(doc.inside !== undefined ? { inside: text(doc.inside, `${field}.inside`) } : {}),
      ...(doc.by_words !== undefined ? { byWords: typeof doc.by_words === 'boolean' ? doc.by_words : fail(`${field}.by_words`, 'must be true or false') } : {}),
      ...(doc.edits !== undefined ? { edits: doc.edits === 'text' || doc.edits === 'own' ? doc.edits as 'text' | 'own' : fail(`${field}.edits`, 'must be text or own') } : {}),
    };
  }), 'rail');
  for (const item of rail) {
    if (item.inside === undefined) continue;
    const parent = rail.find((candidate) => candidate.id === item.inside);
    if (!parent) fail(`rail (${item.id}).inside`, `«${item.inside}» is not a rail id`);
    if (parent!.inside !== undefined || parent!.action) fail(`rail (${item.id}).inside`, `«${item.inside}» must be a top rail screen (not an action, not itself inside another)`);
    if (item.action) fail(`rail (${item.id}).inside`, 'an action item cannot sit inside another item');
  }
  const menu = uniqueIds(list(doc.menu, 'menu').map((item, index) => {
    const field = `menu[${index}]`;
    return { ...entry(item, field), route: route(record(item, field).route, `${field}.route`), accelerator: text(record(item, field).accelerator, `${field}.accelerator`) };
  }), 'menu');
  const accelerators = new Set<string>();
  for (const item of menu) {
    if (accelerators.has(item.accelerator)) fail('menu', `repeats the shortcut «${item.accelerator}»`);
    accelerators.add(item.accelerator);
  }
  const defaultRoute = route(doc.default_route, 'default_route');
  if (!rail.some((item) => !item.action && !item.disabled && item.route === defaultRoute && item.visible)) fail('default_route', `«${defaultRoute}» must be a visible rail route`);
  const chrome = uniqueIds(list(doc.chrome, 'chrome').map((item, index) => entry(item, `chrome[${index}]`)), 'chrome');
  const chats = record(doc.chats, 'chats');
  if (chats.group_by !== 'project') fail('chats.group_by', 'must be project');
  const slot = record(chats.apps_slot, 'chats.apps_slot');
  const operational = record(chats.operational, 'chats.operational');
  const expressions = (value: unknown, at: string): RegExp[] => list(value, at).map((pattern, index) => {
    const source = text(pattern, `${at}[${index}]`);
    try { return new RegExp(source); } catch { return fail(`${at}[${index}]`, 'is not a valid pattern'); }
  });
  const home = record(doc.home === 'bundled' ? bundledHome : doc.home, 'home');
  const count = (key: string): number => {
    const value = home[key];
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fail(`home.${key}`, 'must be a positive whole number');
  };
  const percent = count('low_subscription_percent');
  if (percent > 100) fail('home.low_subscription_percent', 'must be at most 100');
  return {
    defaultRoute,
    home: {
      needsYouMax: count('needs_you_max'),
      workingMax: count('working_max'),
      lowSubscriptionPercent: percent,
      routeRecentMs: count('route_recent_hours') * 3_600_000,
      projectActiveMs: count('project_active_minutes') * 60_000,
    },
    rail,
    menu,
    chrome,
    chats: {
      groupBy: 'project',
      noProjectLabel: text(chats.no_project_label, 'chats.no_project_label'),
      appsSlot: { ...entry(slot, 'chats.apps_slot'), route: route(slot.route, 'chats.apps_slot.route') },
      operational: { ...entry(operational, 'chats.operational'), patterns: expressions(operational.patterns, 'chats.operational.patterns'), programBriefs: expressions(operational.program_briefs, 'chats.operational.program_briefs') },
    },
  };
}

/** Shown = visible to a normal user (or the advanced toggle is on) and every other requirement holds. */
export function desktopEntryShown(item: DesktopMenuEntry, context: DesktopMenuContext): boolean {
  const holds = (word: DesktopMenuRequirement): boolean =>
    word === 'advanced' ? context.advanced : word === 'enterprise' ? context.enterprise === true : context.projectDeploysTo === true;
  const reveal = item.requires.filter((word) => REVEAL_WORDS.has(word));
  if (!item.visible && !reveal.some(holds)) return false;
  return item.requires.filter((word) => !REVEAL_WORDS.has(word)).every(holds);
}

/** A rail route is shown when the tree lists it and its entry is shown. A route the tree does not list is not shown. */
export function desktopRailShown(tree: DesktopMenuTree, href: string, context: DesktopMenuContext): boolean {
  const path = href.split(/[?#]/, 1)[0]?.replace(/\/+$/, '') || '/';
  const item = tree.rail.find((candidate) => !candidate.action && candidate.route === path);
  return item ? desktopEntryShown(item, context) : false;
}

/** The screen entry of a rail route (its label, its place) — action items are never a route's entry. */
export function desktopRailScreen(tree: DesktopMenuTree, href: string): DesktopRailEntry | undefined {
  const path = href.split(/[?#]/, 1)[0]?.replace(/\/+$/, '') || '/';
  return tree.rail.find((candidate) => !candidate.action && candidate.route === path);
}

export interface DesktopRailRow {
  readonly entry: DesktopRailEntry;
  /** Older destinations kept inside this item (Figma E), shown to this viewer, in the policy's order. */
  readonly inside: readonly DesktopRailEntry[];
}

/**
 * DESKTOP-RAIL-EMOJI-MENU — the rail as the person sees it: top rows (screens and actions) in the policy's order, each with
 * the older destinations kept inside it, split into the top block and the bottom block (Settings). A row's `inside` is
 * empty when none of its inside entries is shown. An inside entry whose parent is hidden is not shown either.
 */
export function desktopRailRows(tree: DesktopMenuTree, context: DesktopMenuContext): { readonly top: readonly DesktopRailRow[]; readonly bottom: readonly DesktopRailRow[] } {
  const rows = tree.rail
    .filter((item) => item.inside === undefined && desktopEntryShown(item, context))
    .map((entry) => ({ entry, inside: tree.rail.filter((child) => child.inside === entry.id && desktopEntryShown(child, context)) }));
  return { top: rows.filter((row) => row.entry.position === 'top'), bottom: rows.filter((row) => row.entry.position === 'bottom') };
}

/** The top rail item a route belongs to — itself, or the item it is kept inside (for the rail's «you are here»). */
export function desktopRailOwner(tree: DesktopMenuTree, href: string): DesktopRailEntry | undefined {
  const screen = desktopRailScreen(tree, href);
  if (!screen) return undefined;
  return screen.inside === undefined ? screen : tree.rail.find((item) => item.id === screen.inside);
}

/**
 * What a click on a rail row does — the one answer DesktopRail draws and the sim scene walks: inert (disabled) · an action
 * on its page · a link. Chat opens the cells page in Chat mode, Apps keeps the project, Utilities opens its first utility.
 */
export type DesktopRailTarget = { readonly kind: 'none' } | { readonly kind: 'action'; readonly action: DesktopRailAction; readonly route: `/${string}` } | { readonly kind: 'link'; readonly href: string };
export function desktopRailTarget(entry: DesktopRailEntry, where: { readonly project?: string | null; readonly firstUtilityHref?: string | null; readonly modeQuery?: string } = {}): DesktopRailTarget {
  if (entry.disabled) return { kind: 'none' };
  if (entry.action) return { kind: 'action', action: entry.action, route: entry.route };
  if (entry.route === '/chat') return { kind: 'link', href: `/chat/?${where.modeQuery ?? 'mode'}=chat` };
  if (entry.route === '/apps') return { kind: 'link', href: where.project ? `/apps?project=${encodeURIComponent(where.project)}` : '/apps' };
  if (entry.route === '/utility') return { kind: 'link', href: where.firstUtilityHref ?? '/utility' };
  return { kind: 'link', href: entry.route };
}

/** DESKTOP-BROWSER-RAIL — the rail's action items (Browser …) shown to this viewer, in the policy's order. */
export function desktopRailActions(tree: DesktopMenuTree, context: DesktopMenuContext): readonly (DesktopRailEntry & { readonly action: DesktopRailAction })[] {
  return tree.rail.filter((item): item is DesktopRailEntry & { readonly action: DesktopRailAction } => !!item.action && desktopEntryShown(item, context));
}

/** A chrome piece is shown when its entry is shown; an id the tree does not list stays shown (it is not this tree's). */
export function desktopChromeShown(tree: DesktopMenuTree, id: string, context: DesktopMenuContext): boolean {
  const item = tree.chrome.find((candidate) => candidate.id === id);
  return item ? desktopEntryShown(item, context) : true;
}

export interface DesktopSessionFacts {
  readonly id: string;
  readonly title?: string;
  readonly preview?: string;
}

/** A hand, seat or pinned-worker session — matched on its id, title or the first line of its preview. */
export function isOperationalSession(tree: DesktopMenuTree, session: DesktopSessionFacts): boolean {
  const firstLine = session.preview?.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
  const fields = [session.id, session.title?.trim() ?? '', firstLine].filter((value) => value !== '');
  return tree.chats.operational.patterns.some((pattern) => fields.some((value) => pattern.test(value)));
}

/** Work a program gave to the terminal agent: only the title and only a conversation of the terminal. */
export function isProgramBrief(tree: DesktopMenuTree, session: { readonly source: string; readonly title: string }): boolean {
  return (session.source === 'cli' || session.source === 'tui') && tree.chats.operational.programBriefs.some((pattern) => pattern.test(session.title.trim()));
}

export interface DesktopProjectFacts {
  readonly id: string;
  readonly name: string;
  readonly relations?: readonly { readonly type: string; readonly target: string }[];
}

export interface DesktopChatGroup<S> {
  /** null = the «No project» group. */
  readonly project: DesktopProjectFacts | null;
  readonly label: string;
  readonly sessions: readonly S[];
  /** The Apps slot of this project — present only when the project has an app (never for «No project»). */
  readonly apps: { readonly label: string; readonly route: `/${string}` } | null;
}

/**
 * Chats, multi-project: one group per project (projects with the newest conversation first, then by name), then «No
 * project». A session that names a project the list does not know goes to «No project». Sessions keep their given order.
 * The «No project» group is left out when it is empty unless the caller has unassigned terminals; a project with no conversation yet still shows (it is the project).
 */
export function groupChatsByProject<S extends { projectId?: string; lastTurnAt: string }>(
  tree: DesktopMenuTree,
  sessions: readonly S[],
  projects: readonly DesktopProjectFacts[],
  context: Pick<DesktopMenuContext, 'advanced'> & { includeNoProject?: boolean },
): DesktopChatGroup<S>[] {
  const known = new Map(projects.map((project) => [project.id, project]));
  const byProject = new Map<string, S[]>();
  const loose: S[] = [];
  for (const session of sessions) {
    const owner = session.projectId ? known.get(session.projectId) : undefined;
    if (!owner) { loose.push(session); continue; }
    byProject.set(owner.id, [...(byProject.get(owner.id) ?? []), session]);
  }
  const newest = (list: readonly S[]): number => list.reduce((max, s) => Math.max(max, Date.parse(s.lastTurnAt) || 0), 0);
  const groups: DesktopChatGroup<S>[] = [...projects]
    .sort((a, b) => newest(byProject.get(b.id) ?? []) - newest(byProject.get(a.id) ?? []) || a.name.localeCompare(b.name))
    .map((project) => {
      const deploysTo = (project.relations ?? []).some((relation) => relation.type === 'deploysTo');
      const slot = tree.chats.appsSlot;
      return {
        project,
        label: project.name,
        sessions: byProject.get(project.id) ?? [],
        apps: desktopEntryShown(slot, { ...context, projectDeploysTo: deploysTo }) ? { label: slot.label, route: slot.route } : null,
      };
    });
  if (loose.length > 0 || context.includeNoProject) groups.push({ project: null, label: tree.chats.noProjectLabel, sessions: loose, apps: null });
  return groups;
}
