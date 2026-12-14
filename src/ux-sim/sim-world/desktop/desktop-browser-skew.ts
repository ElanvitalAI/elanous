// DESKTOP-BROWSER-SKEW (대표 12-07 23:4x · minih: the daemon's web app is newer than the installed desktop 0.4.8-dev.0, which
// predates the cells wire #43071) — Terminal mode «Browser» sent «elanous-cells open browser», the old main ignored it, and
// the right column stayed chat + an empty side strip. Sim scene over the REAL CellShell (JSDOM · its real «Open the browser»
// button · its console lines), the REAL RightPanel (current main), and the REAL old-desktop line parser (browser-pane-policy
// parseBrowserWidgetLine — main.ts routes it to expandFromWidget).
// Done-when: old main (never answers the hello): the button's lines include one the old desktop takes as «expand» — never
//            a dead click.
// Done-when: current main that answered (elanous:cells-native, `opensSide`): the button sends only «elanous-cells open browser
//            side», and the RightPanel opens the browser in the side panel place (대표 12-08 DESKTOP-TERMINAL-MODE-BROWSER-SIDE —
//            was «open browser» → its cell).
// Done-when: current main whose answer is still in flight: both lines reach it, and the browser still ends in the side
//            panel (the widget line leaves the host as it is).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { RightPanel, type RightPanelBrowser, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { panelsLayoutPolicy } from '../../../../apps/desktop/src/panels-layout.js';
import { parseBrowserWidgetLine, type Rect } from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { BrowserPaneHost } from '../../../../apps/desktop/src/browser-pane.js';
import { renderPwa } from './overview-render.js';
import type { SimWorldScenario } from '../types.js';

type Listener = (...args: any[]) => void;

class FakeContents {
  readonly listeners = new Map<string, Listener[]>();
  readonly loaded: string[] = [];
  on(event: string, listener: Listener): this { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); return this; }
  async loadFile(path: string): Promise<void> { this.loaded.push(`file:${path}`); }
  async loadURL(url: string): Promise<void> { this.loaded.push(url); }
  async executeJavaScript(): Promise<unknown> { return undefined; }
  setWindowOpenHandler(): void {}
  isDestroyed(): boolean { return false; }
}
class FakeView {
  static all: FakeView[] = [];
  readonly webContents = new FakeContents();
  bounds: Rect | null = null;
  constructor() { FakeView.all.push(this); }
  setBounds(bounds: Rect): void { this.bounds = bounds; }
  setBackgroundColor(): void {}
}

/** A fake BrowserPane: what the right panel asks of it, and the rect it was last laid out at. */
class FakeBrowser implements RightPanelBrowser {
  open = false; page = false; popped = false; driving = false; driver: string | null = null; host: BrowserPaneHost | null = null; rect: Rect | null = null;
  isOpen(): boolean { return this.open && !this.popped; }
  show(): void { if (this.popped) { this.popped = false; } this.open = true; }
  hide(): void { if (this.popped) { this.popped = false; return; } this.open = false; }
  attachHost(host: BrowserPaneHost): void { this.host = host; }
  layout(): void { this.rect = this.host?.browserRect() ?? null; }
  hasPage(): boolean { return this.page; }
  isPoppedOut(): boolean { return this.popped; }
  isAgentDriving(): boolean { return this.driving; }
  drivingPane(): string | null { return this.driving ? this.driver : null; }
  pageTitle(): string { return this.page ? 'Inbox' : ''; }
  popOut(): boolean { this.popped = true; this.host?.browserChanged(false); return true; }
}


export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-SKEW',
  title: 'Terminal-mode «Browser» works on a desktop app older than the web app (real CellShell button · real RightPanel · real old-desktop parser)',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    // The page's console is the wire to the desktop main: every line the real CellShell writes is captured.
    const wire: string[] = [];
    const realInfo = console.info;
    console.info = (...args: unknown[]) => { wire.push(args.map(String).join(' ')); };
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({}), {
      desktopSpaces: true, children: 'Conversation content', navigation: () => 'session-tree',
    }, { url: 'http://device/app/chat/', userAgent: 'Mozilla/5.0 (Macintosh) @elanous/desktop/0.4.8 Chrome/138.0 Electron/37.2.0' });
    const button = (label: string) => [...page.doc.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent === label) ?? null;
    const click = async (label: string): Promise<string[]> => {
      const before = wire.length;
      await page.act(() => { button(label)?.click(); });
      return wire.slice(before).filter((l) => l.startsWith('elanous-cells open') || parseBrowserWidgetLine(l) !== null);
    };
    let oldMainLines: string[] = [];
    let currentMainLines: string[] = [];
    try {
      await click('Terminal');
      check('Terminal mode with the cell bar «Browser» button', { browser: button('Open the browser') !== null, files: button('Open the files') !== null }, { browser: true, files: false });
      // 1 · old main: no answer to the hello ever comes.
      oldMainLines = await click('Open the browser');
      // 2 · current main answers on the cells wire.
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:cells-native', { detail: { browser: { open: false, poppedOut: false, driving: false, title: '', driver: '' }, files: { open: false }, opensSide: true } })); });
      check('after the answer the Files button shows (the wire can open files)', button('Open the files') !== null, true);
      currentMainLines = await click('Open the browser');
    } finally {
      console.info = realInfo;
      await page.close();
    }
    ctx.recorder.event('desktop-browser-skew.lines', { oldMainLines, currentMainLines });
    // The old desktop's main: it parses only its own widget line (no cells wire in that build).
    check('old main: the click carries a line the old desktop opens its side browser on', oldMainLines.some((l) => parseBrowserWidgetLine(l)?.kind === 'expand'), true);
    // 대표 12-08 (DESKTOP-TERMINAL-MODE-BROWSER-SIDE): Terminal mode's «Browser» opens on the right side — was «open browser» (a cell).
    check('current main that answered: the side line alone', currentMainLines, ['elanous-cells open browser side']);

    // The current main (real RightPanel, shipped policy, Terminal mode docked side panel).
    const runCurrentMain = (lines: readonly string[]) => {
      const win: RightPanelWindow = { contentView: { addChildView: () => undefined, removeChildView: () => undefined }, getContentSize: () => [1728, 1080], on: () => undefined, isDestroyed: () => false };
      const browser = new FakeBrowser();
      const stateDir = join(ctx.universeRoot, `desktop-skew-${Math.random().toString(36).slice(2)}`);
      mkdirSync(stateDir, { recursive: true });
      const electron = { WebContentsView: FakeView, shell: { showItemInFolder: () => undefined, openPath: async () => '' } } as unknown as RightPanelElectron;
      const panel = new RightPanel({ electron, window: win, appView: { setBounds: () => undefined }, appPage: { executeJavaScript: async () => undefined },
        browser, stateDir, log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'), policy: panelsLayoutPolicy() });
      panel.setProject({ key: 'p1', name: 'p1', folder: null });
      panel.appConsole('[desktop-mode-panel] 1210,520,518,560');
      panel.appConsole('elanous-cells hello');
      for (const line of lines) {
        // main.ts: a widget line goes to BrowserPane.expandFromWidget (it shows the browser where its host already is).
        if (parseBrowserWidgetLine(line)) { browser.show(); browser.host?.browserChanged(true); continue; }
        panel.appConsole(line.replace(/^elanous-cells /, 'elanous-cells '));
      }
      return { open: browser.open, host: panel.currentBrowserHost() };
    };
    check('current main that answered: the browser opens in the side panel', runCurrentMain(currentMainLines), { open: true, host: 'side' });
    check('current main with its answer in flight: both lines still end in the side panel', runCurrentMain(oldMainLines), { open: true, host: 'side' });
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0]! } : { ok: true };
  },
}];
