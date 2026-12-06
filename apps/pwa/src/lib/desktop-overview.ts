// DESKTOP-OVERVIEW-GRID — the page side of graphs/policies/desktop-overview.yaml (webpack hands the YAML over as text;
// bun test as the parsed object). Rules = src/maturity/desktop-overview.ts · src/maturity/desktop-picker-supply.ts.

import { parse } from 'yaml';
import overviewPack from '../../../../graphs/policies/desktop-overview.yaml';
import { parseDesktopOverviewPolicy, type DesktopOverviewPolicy } from '../../../../src/maturity/desktop-overview';

export function loadDesktopOverviewPolicy(raw: unknown): DesktopOverviewPolicy {
  return parseDesktopOverviewPolicy(typeof raw === 'string' ? parse(raw) : raw);
}

export const DESKTOP_OVERVIEW: DesktopOverviewPolicy = loadDesktopOverviewPolicy(overviewPack);

/**
 * DESKTOP-FIRST-SCREEN — which launcher each desktop pane was started with, read from the page's own pane memory on this
 * device (the terminal pane layouts `elanous.desktop.termPanes.<project>` and the cells `elanous.desktop.cells.v1.<project>`).
 * The daemon only knows a PTY; the badge and Resume need the CLI. Anything unreadable is skipped.
 */
export function launchersFromMemory(storage: Pick<Storage, 'length' | 'key' | 'getItem'> | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!storage) return out;
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    if (typeof n.terminalId === 'string' && typeof n.launcher === 'string' && /^[a-z][a-z0-9-]*$/.test(n.launcher)) out.set(n.terminalId, n.launcher);
    for (const value of Object.values(n)) if (value && typeof value === 'object') visit(value);
  };
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key || !(key.startsWith('elanous.desktop.termPanes.') || key.startsWith('elanous.desktop.cells.v1.'))) continue;
      try { visit(JSON.parse(storage.getItem(key) ?? 'null')); } catch { /* one broken memory never hides the rest */ }
    }
  } catch { /* no storage */ }
  return out;
}
