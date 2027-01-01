// ONE-LEFT-MENU (CEO 12-28: «the left menu must be one and the same, folded and open, on every page» · «the browser from the menu is a
// page, not a room behind a Back button»). The real AppShell, SidebarNav and CellShell in one window; main's side of the cells wire is
// played here. Before 12-28 each page and each view drew its own column: this scene is red there.
import type { SimWorldScenario } from '../types.js';
import { renderPwa } from './overview-render.js';

const PAGES = ['/home/', '/chat/', '/design/', '/rooms/', '/saved/', '/apps/', '/automations/', '/settings/'];
const AGENT = 'Mozilla/5.0 (Macintosh) @elanous/desktop/0.4.31 Chrome/138.0.7204.97 Electron/37.2.0';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-LEFT-MENU',
  title: 'One left menu on every page of the app window, and the browser as a page of its own',
  async run(ctx) {
    const wrong: string[] = [];
    const check = (name: string, ok: boolean, seen?: unknown): void => { ctx.recorder.event('desktop.left-menu.check', { name, ok, ...(ok ? {} : { seen }) }); if (!ok) wrong.push(`${name}: ${JSON.stringify(seen)}`); };
    const said: string[] = [];
    const notices = '../../../../apps/pwa/src/lib/notices.ts';
    const { setNotices } = await import(notices) as { setNotices(next: { known: boolean }): void };
    const info = console.info;
    // The page uses these by their short names: they are the window's.
    const kept = (['localStorage', 'Event', 'CustomEvent', 'MutationObserver'] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    for (const [name, own] of kept) {
      Object.defineProperty(globalThis, name, { configurable: true, get: () => (globalThis.window as unknown as Record<string, unknown> | undefined)?.[name] ?? own?.value });
    }
    console.info = (...args: unknown[]) => { const text = String(args[0] ?? ''); if (text.startsWith('elanous-cells ')) said.push(text.slice('elanous-cells '.length)); };
    try {
      for (const view of ['simple', 'full'] as const) {
        let fullScreen: (full: boolean) => void = () => {};
        const page = await renderPwa('../../../../apps/pwa/src/components/shell/app-window.fixture.tsx', 'AppWindow', () => ({}), { path: '/home/' }, {
          url: 'http://device/app/chat/', userAgent: AGENT, titleBarBridge: { announce: () => ({ fullScreen: false }), onFullScreen: (callback: (full: boolean) => void) => { fullScreen = callback; return () => {}; } }, sessionId: `left-menu-${ctx.seed}`,
          localStorage: { 'elanous.desktop.view.v1': view, 'elanous.pwa.sidebarOpen': '0', 'elanous.desktop.left-menu.v1': 'folded' },
        });
        try {
          // Nothing is laid out here: the cells get the size of a window.
          Object.defineProperty(page.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
          Object.defineProperty(page.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
          const find = (el: string) => page.doc.querySelector<HTMLElement>(`[data-el="${el}"]`);
          const press = (el: string) => page.act(() => { find(el)?.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })); });
          const event = (name: string, detail?: unknown) => page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent(name, { detail })); });
          // What decides where an icon stands: the column's width, the button above, the rows in their order and their own size. The mark of the page is no part of it.
          const column = () => {
            const all = page.doc.querySelectorAll<HTMLElement>('[data-el="desktop.rail"]');
            const menu = all[0]?.closest<HTMLElement>('aside');
            return JSON.stringify({ menus: all.length, width: menu?.style.width ?? null, button: !!menu?.querySelector('[data-el="desktop.side.left.toggle"]'), buttons: page.doc.querySelectorAll('[data-el="desktop.side.left.toggle"]').length,
              bells: page.doc.querySelectorAll('[data-el="notices.bell"]').length, bellInMenu: !!menu?.querySelector('[data-el="notices.bell"]'),
              rows: [...(menu?.querySelectorAll<HTMLElement>('[data-rail-row]') ?? [])].map((row) => [row.dataset.railRow, row.children.length, (row.firstElementChild?.className ?? '').split(' ').filter((c) => /^(h-|w-|p[lrxy]?-|gap-)/.test(c)).join(' ')]) });
          };
          const current = () => [...page.doc.querySelectorAll<HTMLElement>('[data-rail-row] [aria-current="page"]')].map((row) => row.closest<HTMLElement>('[data-rail-row]')!.dataset.railRow).join();
          // The three window buttons of the Mac stand over the top of the menu: it starts below the first line, its button is never under them.
          const first = () => {
            const space = find('desktop.menu')?.firstElementChild as HTMLElement | null | undefined;
            return { line: !!page.doc.querySelector('[data-window-title-strip]'), kept: space?.hasAttribute('data-rail-title-space') ? space.style.height : null };
          };
          const line = (name: string, want: ReturnType<typeof first>) => check(`${view}: ${name}`, JSON.stringify(first()) === JSON.stringify(want), first());
          line('the menu starts below the first line of the window', { line: true, kept: null });
          if (view === 'simple') {
            await page.update!({ path: '/chat/' });
            line('where the page has the first line, the menu keeps the same height free', { line: false, kept: '28px' });
            await page.act(() => fullScreen(true));
            line('in a full-screen window too, or the icons would jump between this page and the others', { line: false, kept: '28px' });
            await page.act(() => fullScreen(false));
          }
          await page.act(() => setNotices({ known: true }));
          for (const state of ['folded', 'open']) {
            const seen = new Map<string, string>();
            for (const path of PAGES) {
              await page.update!({ path });
              seen.set(path, column());
              if (path === '/chat/') {
                await event('elanous:select-desktop-mode', 'terminal'); seen.set('terminal', column());
                check(`${view} ${state}: the terminal's own list, not the chat's`, page.doc.querySelector('[data-page-list]')?.textContent === 'list of terminal', page.doc.querySelector('[data-page-list]')?.textContent ?? null);
                await event('elanous:select-desktop-mode', 'chat');
              }
            }
            const kinds = new Set(seen.values());
            check(`${view} ${state}: one menu, the same on ${seen.size} pages`, kinds.size === 1 && [...kinds][0]!.startsWith('{"menus":1,"width":"') && [...kinds][0]!.includes('"button":true,"buttons":1,"bells":1,"bellInMenu":true'), Object.fromEntries(seen));
            if (state === 'folded') {
              await press('desktop.side.left.toggle');
              check(`${view}: one press opens it for every page`, page.window.localStorage.getItem('elanous.desktop.left-menu.v1') === 'open', page.window.localStorage.getItem('elanous.desktop.left-menu.v1'));
            }
          }

          // The browser from the menu, over a terminal with nothing at the side.
          await page.update!({ path: '/chat/' });
          await event('elanous:select-desktop-mode', 'terminal');
          said.length = 0;
          await press('desktop.rail.browser');
          await event('elanous:cells-native', { browser: { open: true, poppedOut: false, driving: false, title: 'Example', side: false }, files: { open: false } });
          check(`${view}: Browser is the page that is marked`, current() === 'browser', current());
          check(`${view}: it has no «Back to …»`, !/Back to|돌아가기/.test(page.doc.body.textContent ?? '') && !!page.doc.querySelector('[data-desktop-full="browser"]'), page.doc.querySelector('[data-desktop-full]')?.outerHTML.slice(0, 200) ?? null);
          await press('desktop.rail.terminal');
          check(`${view}: back at the terminal it is as before, no browser in it`, current() === 'terminal' && !page.doc.querySelector('[data-cell-kind="browser"]') && said.includes('close browser') && said.includes('back browser side'), { current: current(), said });

          // The same visit with the browser open at the side: it is there again afterwards.
          await event('elanous:cells-native', { browser: { open: false, poppedOut: false, driving: false, title: 'Example', side: true }, files: { open: false } });
          said.length = 0;
          await press('desktop.rail.browser');
          await event('elanous:cells-native', { browser: { open: true, poppedOut: false, driving: false, title: 'Example', side: false }, files: { open: false } });
          await press('desktop.rail.terminal');
          check(`${view}: a browser at the side is at the side again`, said.includes('back browser side') && !said.includes('close browser') && !page.doc.querySelector('[data-cell-kind="browser"]'), said);

          // «Put beside» in the browser's own bar: from the page to the side of the terminal one came from, open there whatever was before.
          await event('elanous:cells-native', { browser: { open: false, poppedOut: false, driving: false, title: '', side: false }, files: { open: false }, opensSide: true });
          await press('desktop.rail.browser');
          await event('elanous:cells-native', { browser: { open: true, poppedOut: false, driving: false, title: 'Example', side: false }, files: { open: false }, opensSide: true });
          said.length = 0;
          await event('elanous:browser-beside');
          check(`${view}: put beside, the terminal is the page and the browser is asked to its side`, current() === 'terminal' && said.includes('open browser side') && !said.includes('close browser')
            && page.doc.querySelector('[data-el="desktop.side.right.toggle"]')?.getAttribute('aria-label')?.startsWith('Hide') === true, { current: current(), said, right: page.doc.querySelector('[data-el="desktop.side.right.toggle"]')?.outerHTML.slice(0, 200) });
        } finally { await page.act(() => setNotices({ known: false })); await page.close(); }
      }
    } finally {
      console.info = info;
      for (const [name, own] of kept) { if (own) Object.defineProperty(globalThis, name, own); else Reflect.deleteProperty(globalThis, name); }
    }
    return wrong.length ? { ok: false, reason: 'one-left-menu', diff: wrong.join('\n').slice(0, 1800) } : { ok: true };
  },
}];
