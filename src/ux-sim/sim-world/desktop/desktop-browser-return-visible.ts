import { mkdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { RightPanel, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { FakeView, rig } from './fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

const fixture = (parse(readFileSync(new URL('../../worlds/packs/desktop/desktop-browser-return-visible.yaml', import.meta.url), 'utf8')) as { fixture: { viewport: { width: number; height: number; page_width: number; page_height: number; dock_x: number; dock_width: number }; page_url: string; browser_url: string; history_url: string; second_tab_url: string } }).fixture;
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-RETURN-VISIBLE',
  title: 'Return from a terminal browser cell to the visible side browser',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'browser-return');
    mkdirSync(home, { recursive: true });
    const dom = new JSDOM('<main></main>', { url: fixture.page_url, pretendToBeVisual: true, runScripts: 'outside-only' });
    const win = dom.window;
    win.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const globals = globalThis as Record<string, unknown>;
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'HTMLInputElement', 'HTMLTextAreaElement', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'localStorage', 'sessionStorage', 'location', 'history', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const saved = keys.map((key) => Object.getOwnPropertyDescriptor(globals, key));
    const windowValues = win as unknown as Record<string, unknown>;
    for (const key of keys) {
      const value = key === 'window' ? win : key === 'document' ? win.document : key === 'navigator' ? win.navigator : key === 'IS_REACT_ACT_ENVIRONMENT' ? true : windowValues[key];
      Object.defineProperty(globals, key, { configurable: true, writable: true, value: typeof value === 'function' && /^[a-z]/.test(key) ? value.bind(win) : value });
    }
    Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => fixture.viewport.page_width });
    Object.defineProperty(win.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => fixture.viewport.page_height });
    win.HTMLElement.prototype.getBoundingClientRect = () => ({ x: fixture.viewport.dock_x, y: 0, width: fixture.viewport.dock_width, height: fixture.viewport.height, top: 0, left: fixture.viewport.dock_x, right: fixture.viewport.dock_x + fixture.viewport.dock_width, bottom: fixture.viewport.height, toJSON: () => ({}) });
    const react = requirePwa('react') as { createElement(c: unknown, p: object | null, ...children: unknown[]): unknown; act(f: () => void | Promise<void>): Promise<void> };
    const { createRoot } = requirePwa('react-dom/client') as { createRoot(host: Element): { render(node: unknown): void; unmount(): void } };
    const root = createRoot(win.document.querySelector('main')!);
    const info = console.info;
    try {
      const pwa = (path: string): Promise<any> => import(`../../../../apps/pwa/src/${path}`);
      const { CellShell } = await pwa('components/cells/CellShell.tsx');
      const { DaemonContext } = await pwa('components/providers/DaemonProvider.tsx');
      const { SELECT_DESKTOP_MODE_EVENT } = await pwa('lib/desktop-space.ts');
      const b = rig(home);
      let appWidth = 0;
      let holdChatCheck = false;
      let releaseChatCheck: (() => void) | undefined;
      const panel = new RightPanel({
        electron: { WebContentsView: FakeView, shell: { showItemInFolder: () => {}, openPath: async () => '' } } as unknown as RightPanelElectron,
        window: { contentView: b.mainRoot, getContentSize: () => [fixture.viewport.width, fixture.viewport.height], on: () => {}, isDestroyed: () => false } as unknown as RightPanelWindow,
        appView: { setBounds: (rect) => { appWidth = rect.width; } },
        appPage: { executeJavaScript: async (code) => {
          const result = win.eval(code);
          if (holdChatCheck && code.includes('data-desktop-space=chat')) await new Promise<void>((resolve) => { releaseChatCheck = resolve; });
          return result;
        } }, browser: b.pane, stateDir: home, htmlDir: home, log: () => {},
      });
      console.info = (...args: unknown[]) => { const line = String(args[0] ?? ''); if (line.startsWith('elanous-cells ') || line.startsWith('[desktop-mode-panel] ')) panel.appConsole(line); };
      const daemon = { client: { fetchJson: async () => ({}) }, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'conversation', setConfig: () => {}, setSessionId: () => {} };
      await react.act(async () => root.render(react.createElement(DaemonContext.Provider, { value: daemon }, react.createElement(CellShell, { desktopSpaces: true, Terminal: () => null, children: react.createElement('p', null, 'chat') }))));
      await react.act(async () => { win.dispatchEvent(new win.CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: 'terminal' })); });
      await react.act(async () => { b.pane.openForPerson(fixture.browser_url); });
      const page = b.views.find((view) => view.webContents.url === fixture.browser_url)!;
      await react.act(async () => {
        await page.webContents.loadURL(fixture.history_url);
        b.pane.newPersonTab(fixture.second_tab_url);
        b.pane.selectPersonTab(0);
      });
      const views = [...b.views];
      await react.act(async () => { panel.appConsole('elanous-cells open browser'); });
      const inCell = panel.currentBrowserHost() === 'cell';
      holdChatCheck = true;
      await react.act(async () => { win.dispatchEvent(new win.CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: 'chat' })); });
      await react.act(async () => { win.dispatchEvent(new win.Event('elanous:rail-browser')); });
      const checkWasHeld = releaseChatCheck !== undefined;
      await react.act(async () => { releaseChatCheck?.(); await Promise.resolve(); });
      holdChatCheck = false;
      const staleChatIgnored = checkWasHeld && win.document.querySelector('[data-desktop-full=browser]') !== null && panel.currentBrowserHost() === 'cell';
      const unchangedInFull = win.document.querySelector('[data-desktop-full=browser]') !== null && panel.currentBrowserHost() === 'cell';
      if (!staleChatIgnored) return { ok: false, reason: 'stale Chat response moved the full browser from its cell', diff: `host=${panel.currentBrowserHost()} checkWasHeld=${checkWasHeld}` };
      await react.act(async () => { (win.document.querySelector('[data-el="desktop.browser-full.back"]') as HTMLElement).click(); });
      await react.act(async () => { win.dispatchEvent(new win.CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: 'terminal' })); });
      holdChatCheck = true;
      releaseChatCheck = undefined;
      await react.act(async () => { win.dispatchEvent(new win.CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: 'chat' })); });
      const duplicateCheckHeld = releaseChatCheck !== undefined;
      await react.act(async () => { panel.appConsole('[desktop-mode-panel] reset'); });
      await react.act(async () => { releaseChatCheck?.(); await Promise.resolve(); });
      holdChatCheck = false;
      const actual = {
        inCell, staleChatIgnored, unchangedInFull, duplicateCheckHeld, host: panel.currentBrowserHost(), visible: page.parent === b.mainRoot && panel.browserRect() !== null && (page.bounds?.x ?? 0) >= appWidth,
        sameViews: views.length === b.views.length && views.every((view, i) => b.views[i] === view),
        history: page.webContents.loads, tabs: b.views.filter((view) => view.webContents.url.startsWith('https:')).map((view) => view.webContents.url),
      };
      // Literal expectations are sourced from the scene pack's fixture.
      const expected = { inCell: true, staleChatIgnored: true, unchangedInFull: true, duplicateCheckHeld: true, host: 'side', visible: true, sameViews: true, history: ['https://mail.example/', 'https://mail.example/inbox'], tabs: ['https://mail.example/inbox', 'https://docs.example/'] };
      ctx.recorder.event('desktop.check', { actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: 'browser return mismatch', diff: JSON.stringify({ actual, expected }) };
      return { ok: true };
    } finally {
      console.info = info;
      await react.act(async () => root.unmount());
      keys.forEach((key, i) => { const descriptor = saved[i]; if (descriptor) Object.defineProperty(globals, key, descriptor); else delete globals[key]; });
      win.close();
    }
  },
}];
