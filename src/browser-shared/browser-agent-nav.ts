import { BrowserActionError, type Cdp } from './browser-agent-actions.js';

type HistoryEntry = { id: number; url: string };

async function history(cdp: Cdp): Promise<{ currentIndex: number; entries: HistoryEntry[] }> {
  const result = await cdp('Page.getNavigationHistory');
  const entries = result.entries;
  const index = result.currentIndex;
  if (!Array.isArray(entries) || !Number.isInteger(index) || (index as number) < 0 || (index as number) >= entries.length ||
      entries.some((entry) => !entry || !Number.isInteger(entry.id) || typeof entry.url !== 'string')) {
    throw new BrowserActionError('eval-error', 'Could not read navigation history');
  }
  return { currentIndex: index as number, entries: entries as HistoryEntry[] };
}

async function move(cdp: Cdp, delta: number, check?: (url: string) => void): Promise<{ url: string }> {
  const { currentIndex, entries } = await history(cdp);
  const entry = entries[currentIndex + delta];
  if (!entry) throw new BrowserActionError('not-found', delta < 0 ? 'No previous page' : 'No next page');
  check?.(entry.url);
  await cdp('Page.navigateToHistoryEntry', { entryId: entry.id });
  return { url: entry.url };
}

export async function backAction(cdp: Cdp, check?: (url: string) => void): Promise<{ url: string }> { return move(cdp, -1, check); }
export async function forwardAction(cdp: Cdp, check?: (url: string) => void): Promise<{ url: string }> { return move(cdp, 1, check); }
export async function reloadAction(cdp: Cdp): Promise<{ url: string }> {
  const { currentIndex, entries } = await history(cdp);
  await cdp('Page.reload');
  return { url: entries[currentIndex]!.url };
}

type Tab = { id: string; space: string; url: string; title: string };
const isAgentSpace = (space: string): boolean => space === 'agent' || /^member:\S+$/.test(space);
export function agentTabs<T extends Tab>(tabs: readonly T[]): T[] {
  return tabs.filter((tab) => isAgentSpace(tab.space));
}
export function refuseUnlessAgentTab(tabs: readonly Tab[], id: string): void {
  const tab = tabs.find((item) => item.id === id);
  if (!tab) throw new BrowserActionError('not-found', 'Tab not found');
  if (!isAgentSpace(tab.space)) throw new BrowserActionError('human-space', 'The person’s tab cannot be controlled by the agent');
}
