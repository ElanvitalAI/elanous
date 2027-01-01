// PHONE-APP-NO-WEB-MENUS (CEO 12-29, on an opened phone: a second terminal stood where the chat belongs). A page inside the phone app may
// lose `?embed=` on its way; the web's own menu, with its own terminal, came up inside the app then. The real AppShell, at phone width:
// in a browser the menu is there, in the phone app no page draws one.
import type { SimWorldScenario } from '../types.js';
import { renderPwa } from './overview-render.js';

const PAGES = ['/home/', '/settings/', '/saved/'];
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHONE-APP-NO-WEB-MENUS',
  title: 'A page inside the phone app never draws the menus of the web',
  async run(ctx) {
    const seen: { app: boolean; path: string; menus: number; page: boolean }[] = [];
    // The page uses these by their short names: they are the window's.
    const kept = (['Event', 'CustomEvent', 'localStorage', 'MutationObserver'] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    for (const [name, own] of kept) {
      Object.defineProperty(globalThis, name, { configurable: true, get: () => (globalThis.window as unknown as Record<string, unknown> | undefined)?.[name] ?? own?.value });
    }
    try {
      const page = await renderPwa('../../../../apps/pwa/src/components/shell/app-window.fixture.tsx', 'AppWindow', () => ({}), { path: PAGES[0]! }, {
        url: 'http://device/app/home/', userAgent: PHONE,
      });
      try {
        const phoneWidth = 390; // not-policy: the width of a folded phone in this scene
        Object.defineProperty(page.window, 'innerWidth', { configurable: true, value: phoneWidth });
        await page.act(() => { page.window.dispatchEvent(new page.window.Event('resize')); });
        for (const app of [false, true]) {
          page.doc.documentElement.toggleAttribute('data-phone-app', app);
          for (const path of PAGES) {
            await page.update!({ path });
            seen.push({ app, path, menus: page.doc.querySelectorAll('nav').length, page: !!page.doc.querySelector(`[data-page="${path}"]`) });
          }
        }
      } finally { await page.close(); }
    } finally {
      for (const [name, own] of kept) { if (own) Object.defineProperty(globalThis, name, own); else Reflect.deleteProperty(globalThis, name); }
    }
    ctx.recorder.event('phone-app.menus', { seen });
    const wrong = seen.filter((one) => !one.page || (one.app ? one.menus !== 0 : one.menus === 0));
    return wrong.length ? { ok: false, reason: 'web-menu-in-the-phone-app', diff: JSON.stringify(wrong) } : { ok: true };
  },
}];
