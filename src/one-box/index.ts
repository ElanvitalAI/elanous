/**
 * One list, many surfaces. Add a source by implementing OneBoxSource.rows(query, max)
 * with local matching and stable order, then register it in browserSources (native data)
 * or the caller's source snapshot. The ranker and renderers do not need a kind branch.
 * Rows carry plain-data actions; each host dispatches a picked action through its existing
 * navigation or approval door. Keep I/O and drawing out of this directory.
 */
import { addressSuggestions, bareUrl, type SuggestSource } from './sites';
import { commandItems, filterCommands, type CommandItem } from './commands';
import { readFormula } from '../widget-sums/live-block';
import { isHiddenOrKeyPath } from './local';
export { nextAttention, paletteKeyLabel } from './commands';
export { calcSource } from './calc';
export { isHiddenOrKeyPath } from './local';

export type OneBoxKind = 'site' | 'tab' | 'command' | 'project' | 'decision' | 'recipe' | 'calculation' | 'program' | 'file';
export type OneBoxAction =
  | { type: 'navigate'; url: string }
  | { type: 'route'; href: string; arrival?: boolean }
  | { type: 'tab'; id: string }
  | { type: 'command'; id: string }
  | { type: 'recipe'; id: string }
  | { type: 'ask'; text: string }
  | { type: 'copy'; text: string }
  | { type: 'calculation' }
  | { type: 'open-local'; path: string; itemKind: 'program' | 'file' };
export interface OneBoxRow {
  readonly id: string;
  readonly kind: OneBoxKind;
  readonly title: string;
  readonly detail: string;
  readonly action: OneBoxAction;
  readonly keywords?: readonly string[];
  readonly icon?: string;
}
/** A source owns matching and its stable order. The aggregator never switches on kind. */
export interface OneBoxSource { readonly handlesCalculations?: boolean; rows(query: string, max: number): readonly OneBoxRow[] }
/** Rows whose words begin with what was typed: «com» does not bring every command. */
export function sourceRows(rows: readonly OneBoxRow[]): OneBoxSource {
  return { rows: query => {
    const q = query.trim().toLocaleLowerCase();
    return rows.filter(row => [row.title, ...(row.keywords ?? [])].some(text => ` ${text.toLocaleLowerCase()}`.includes(` ${q}`)));
  } };
}
/** Open tabs match like sites do: anywhere in the title or the address without its scheme. */
export function tabSource(tabs: BrowserSources['tabs']): OneBoxSource {
  return { rows: query => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/);
    return tabs.filter(tab => words.every(word => `${bareUrl(tab.url)} ${tab.title}`.toLocaleLowerCase().includes(word)))
      .map(tab => ({ id: `tab:${tab.id}`, kind: 'tab', title: tab.title, detail: tab.url, action: { type: 'tab', id: tab.id } }));
  } };
}
export function siteSource(history: readonly SuggestSource[], bookmarks: readonly SuggestSource[]): OneBoxSource {
  // Template bookmarks need the bookmark panel's value prompt, not direct navigation.
  return { rows: (query, max) => addressSuggestions(query, history.filter(row => !row.url.includes('{query}')), bookmarks.filter(row => !row.url.includes('{query}')), max).map(row => ({
    id: `site:${row.url}`, kind: 'site', title: row.title, detail: row.url,
    action: { type: 'navigate', url: row.url }, icon: row.kind === 'bookmark' ? '★' : '↻',
  })) };
}
export function paletteSource(
  menu: Parameters<typeof commandItems>[0], projects: Parameters<typeof commandItems>[1],
  decisions: Parameters<typeof commandItems>[2], utilities: readonly CommandItem[] = [],
): OneBoxSource {
  const items = [...commandItems(menu, projects, decisions), ...utilities];
  return { rows: query => filterCommands(items, query).map(item => ({
    id: `${item.kind}:${item.href}`, kind: item.kind === 'project' || item.kind === 'decision' ? item.kind : 'command',
    title: item.label, detail: item.shortcut ?? item.kind,
    action: { type: 'route', href: item.href, arrival: item.kind === 'project' || item.kind === 'decision' },
  })) };
}
/** No I/O, clocks, logging, platform APIs, or hidden registry. Caller snapshots are the entire input. */
export function oneBox(query: string, sources: readonly OneBoxSource[], max: number, askLabel = 'Ask AI'): OneBoxRow[] {
  if (max <= 0) return [];
  max = Math.floor(max);
  if (!Number.isFinite(max) || max <= 0) return [];
  const sourceRows = sources.map(source => source.rows(query, max));
  const hasCalculationSource = sources.some(source => source.handlesCalculations);
  const formula = !hasCalculationSource && /^[\d\s.+*/()%×÷−-]+$/u.test(query) && /[+*/%×÷−-]/u.test(query) ? readFormula(query, [], true) : null;
  const value = formula?.({});
  const explicitCalculation = sourceRows.flat().find(row => row.id === 'calculation' && row.action.type === 'copy');
  const calculation: OneBoxRow[] = explicitCalculation ? [explicitCalculation] : value !== undefined && Number.isFinite(value) ? [{ id: 'calculation', kind: 'calculation', title: String(value), detail: query, action: { type: 'calculation' } }] : [];
  const seen = new Set<string>(calculation.map(row => row.id));
  const found = sourceRows.map(rows => rows.filter(row => !seen.has(row.id) && seen.add(row.id)));
  const ask: OneBoxRow[] = query.trim() && calculation.length < max ? [{ id: 'ask', kind: 'command', title: `${askLabel}: ${query}`, detail: '', action: { type: 'ask', text: query } }] : [];
  const room = max - ask.length - calculation.length;
  // The first source (sites, as before) leads, but a long history leaves up to half of the rows to tabs, commands and recipes.
  const others = Math.min(Math.floor(room / 2), found.slice(1).reduce((sum, rows) => sum + rows.length, 0));
  const lead = (found[0] ?? []).slice(0, room - others);
  return [...calculation, ...lead, ...found.slice(1).flat().slice(0, room - lead.length), ...ask];
}
export function composingEnter(event: { key: string; isComposing?: boolean; keyCode?: number }): boolean {
  return event.key === 'Enter' && (event.isComposing === true || event.keyCode === 229);
}

export interface BrowserSources {
  /** The native browser snapshot was only partially available. */
  readonly missing?: boolean;
  readonly history: readonly SuggestSource[];
  readonly bookmarks: readonly SuggestSource[];
  readonly tabs: readonly { id: string; title: string; url: string }[];
  readonly commands: readonly { id: string; title: string; detail: string; keywords?: readonly string[] }[];
  readonly recipes: readonly { id: string; title: string }[];
  readonly quicklinks?: readonly { keyword: string; title: string; url: string }[];
}
/** Added sources belong here once; both surfaces consume this adapter. */
export function browserSources(snapshot: BrowserSources): OneBoxSource[] {
  const links: OneBoxSource = { rows(query) {
    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(query.trim());
    if (!match) return [];
    return (snapshot.quicklinks ?? []).filter(link => link.keyword.toLowerCase() === match[1]!.toLowerCase()).flatMap(link => {
      try {
        const url = new URL(link.url.replaceAll('{query}', encodeURIComponent(match[2] ?? '')));
        if (!['http:', 'https:'].includes(url.protocol)) return [];
        return [{ id: `quicklink:${link.keyword}`, kind: 'site' as const, title: link.title, detail: link.url,
          action: { type: 'navigate' as const, url: url.href } }];
      } catch { return []; }
    });
  } };
  return [siteSource(snapshot.history, snapshot.bookmarks), links, tabSource(snapshot.tabs), sourceRows([
    ...snapshot.commands.map(command => ({ id: `command:${command.id}`, kind: 'command' as const, title: command.title, detail: command.detail, keywords: command.keywords, action: { type: 'command' as const, id: command.id } })),
    ...snapshot.recipes.map(recipe => ({ id: `recipe:${recipe.id}`, kind: 'recipe' as const, title: recipe.title, detail: '', action: { type: 'recipe' as const, id: recipe.id } })),
  ])];
}

export function localEntrySource(entries: readonly { kind: 'program' | 'file'; name: string; path: string; detail: string }[]): OneBoxSource {
  return { rows: (query, max) => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return [];
    return entries
      .filter(entry => !isHiddenOrKeyPath(entry.name) && entry.name.toLocaleLowerCase().includes(q))
      .slice(0, max)
      .map(entry => ({
        id: `${entry.kind}:${entry.path}`,
        kind: entry.kind,
        title: entry.name,
        detail: entry.detail,
        action: { type: 'open-local', path: entry.path, itemKind: entry.kind },
      }));
  } };
}

/** Decision cycling belongs to the same part as palette matching. */
export function nextAttentionRow(items: readonly OneBoxRow[], current: string): OneBoxRow | null {
  const decisions = items.filter(row => row.kind === 'decision');
  const index = decisions.findIndex(row => row.action.type === 'route' && row.action.href === current);
  return decisions[(index + 1) % decisions.length] ?? null;
}
export function readOneBoxAction(value: unknown): OneBoxAction | null {
  if (!value || typeof value !== 'object') return null;
  const action = value as Record<string, unknown>;
  if (action.type === 'navigate' && typeof action.url === 'string' && /^https?:\/\//i.test(action.url)) return { type: 'navigate', url: action.url };
  if ((action.type === 'tab' || action.type === 'command' || action.type === 'recipe') && typeof action.id === 'string' && action.id.length > 0) return { type: action.type, id: action.id };
  if (action.type === 'ask' && typeof action.text === 'string') return { type: 'ask', text: action.text };
  if (action.type === 'calculation') return { type: 'calculation' };
  if (action.type === 'open-local' && typeof action.path === 'string' && action.path.length > 0 && (action.itemKind === 'program' || action.itemKind === 'file') && !isHiddenOrKeyPath(action.path)) {
    return { type: 'open-local', path: action.path, itemKind: action.itemKind };
  }
  return null;
}
