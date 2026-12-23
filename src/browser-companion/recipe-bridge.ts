import { callCompanion } from '../tool-runtime/companion-browser-runtimes.js';
import type { DesktopBrowserToolName } from '../tool-runtime/desktop-browser-catalog.js';

// Reuse the recipe interpreter and the hub's action receipts. Never silently choose another tab.
export function bindCompanionRecipe(tabId: number) {
  if (!Number.isSafeInteger(tabId) || tabId < 0) throw new Error('Choose a valid shared tab ID.');
  return async (name: DesktopBrowserToolName, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (name === 'desktop_browser_state') {
      const state = await callCompanion('companion_browser_state', {});
      if (state.ok !== true || (state.readiness as { ready?: boolean } | undefined)?.ready === false)
        return { ...state, ok: false, webDemoSupported: false };
      const site = typeof args.origin === 'string' && args.origin ? args.origin : 'the recipe site';
      if (state.paired !== true) {
        return {
          ...state,
          ok: false,
          code: 'not-paired',
          webDemoSupported: false,
          error: `The Elanous extension is not connected. Reopen ${site} in your browser, connect the Elanous side panel, and share tab ${tabId} («Share this tab»).`,
        };
      }
      const reply = await callCompanion('companion_browser_tabs', {});
      const tab = Array.isArray(reply.tabs) ? reply.tabs.find(t => t.id === tabId) : undefined;
      if (!tab && reply.ok === true) {
        return {
          ...reply,
          ok: false,
          code: 'not-shared',
          webDemoSupported: false,
          error: `Tab ${tabId} is not shared with Elanous. Reopen ${site} in tab ${tabId} and press «Share this tab» in the Elanous side panel.`,
        };
      }
      return { ...reply, ...tab, ok: reply.ok === true && !!tab, webDemoSupported: !!tab };
    }
    if (name === 'desktop_browser_click' || name === 'desktop_browser_type') {
      return callCompanion(name === 'desktop_browser_click' ? 'companion_browser_click' : 'companion_browser_type',
        { ...args, tabId });
    }
    throw new Error('Record or correct the recipe in a desktop agent tab, then repeat it in the shared tab.');
  };
}
