import type { BrowserSources, OneBoxSource } from './index';
import { bareUrl } from './sites';

/** The runtime catalog stays authoritative; this adapter preserves its order and prefix matching. */
export function chatCommandSource(commands: readonly { name: string; description: string; descriptionKey?: string }[]): OneBoxSource {
  return { rows: query => commands.filter(command => command.name.toLowerCase().startsWith(query.trim().toLowerCase())).map(command => ({
    id: `chat:${command.name}`, kind: 'command', title: command.name, detail: command.descriptionKey ?? command.description,
    action: { type: 'command', id: `chat:${command.name}` },
  })) };
}
export interface ChatPage {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly kind: 'tab' | 'bookmark' | 'history';
  readonly tabId?: string;
}
/** Local snapshot: tabs first; a saved address already open is represented by its tab. */
export function chatPages(snapshot: BrowserSources): ChatPage[] {
  const webPage = (address: string) => {
    try { const url = new URL(address); return url.protocol === 'https:' || url.protocol === 'http:'; } catch { return false; }
  };
  const pages: ChatPage[] = [];
  const seen = new Set<string>();
  const add = (page: ChatPage) => {
    if (!webPage(page.url) || seen.has(page.url)) return;
    seen.add(page.url); pages.push(page);
  };
  for (const tab of snapshot.tabs) {
    if (!webPage(tab.url)) continue;
    pages.push({ ...tab, id: `tab:${tab.id}`, kind: 'tab', tabId: tab.id }); seen.add(tab.url);
  }
  for (const page of snapshot.bookmarks) add({ ...page, id: `bookmark:${page.url}`, kind: 'bookmark' });
  for (const page of snapshot.history) add({ ...page, id: `history:${page.url}`, kind: 'history' });
  return pages;
}
/** Pages match like open tabs do: every word, anywhere in the title or the address without its scheme. */
export function chatPageSource(pages: readonly ChatPage[]): OneBoxSource {
  return { rows: query => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/);
    return pages.filter(page => words.every(word => `${bareUrl(page.url)} ${page.title}`.toLocaleLowerCase().includes(word)))
      .map(page => ({ id: page.id, kind: page.kind === 'tab' ? 'tab' : 'site', title: page.title, detail: page.url, action: { type: 'command', id: page.id } }));
  } };
}
