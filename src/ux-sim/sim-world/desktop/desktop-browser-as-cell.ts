// DESKTOP-BROWSER-AS-CELL (대표 12-06 12:5x · DESKTOP-SHELL-REDESIGN §4e ④) — sim scene over the REAL RightPanel (Electron main)
// with fake Electron views, the REAL wire (apps/desktop/src/cell-host.ts) and the REAL page rules (src/maturity
// desktop-cell-layout.ts): the page says hello, main reports its native views, the page folds them into cells and says
// where they go, main puts the views there.
// Done-when: right panel closed is the default: with the page drawing cells the app view keeps the whole window (no strip).
// Done-when: an empty browser makes no cell — a remembered «browser open» with no page is not reopened after a restart.
// Done-when: the browser opening = a browser cell: 2560 dual focus (the asking terminal left, the browser right) · 1440
//            the browser takes the focus slot — and the native view lands exactly on the cell's box.
// Done-when: the agent driving pins its cell left (2560) and the focus goes back when it stops.
// Done-when: ⇧⌘O pop-out takes the browser cell out of the layout (no native rect); docking brings it back.
// Done-when: closing the browser cell from the page closes the browser; the Files view is a cell the same way.
// Done-when: a page that never says hello (an older web app) keeps the old right panel.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { RightPanel, type RightPanelBrowser, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { panelsLayoutPolicy } from '../../../../apps/desktop/src/panels-layout.js';
import type { BrowserPaneHost } from '../../../../apps/desktop/src/browser-pane.js';
import type { Rect } from '../../../../apps/desktop/src/browser-pane-policy.js';
import {
  BROWSER_CELL_ID, FILES_CELL_ID, cellLayout, defaultCellState, focusCell, openCell, parseDesktopCellLayout, parseNativeCellsState, reconcileNativeCells, toggleGrid,
  type CellState,
} from '../../../maturity/desktop-cell-layout.js';
import type { SimWorldScenario } from '../types.js';
import { FakeView as RealPaneView, rig as browserRig, toolbarOf } from './fake-desktop-browser.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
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

const NATIVE_RE = /detail: (\{.*\}) \}\)\)$/;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-AS-CELL',
  title: 'The browser and the files are cells: no right panel, dual focus, driving pin, pop-out, empty browser = no cell',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    const policy = parseDesktopCellLayout(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')));
    const electron = { WebContentsView: FakeView, shell: { showItemInFolder: () => undefined, openPath: async () => '' } } as unknown as RightPanelElectron;
    // §6: the shipped policy keeps the side panel (replaced_by_cells: false); this scene runs the cell mode it can switch on.
    const shipped = panelsLayoutPolicy();
    const cellsPolicy = { ...shipped, right: { ...shipped.right, replacedByCells: true } };

    /** One desktop window: the real RightPanel, a fake browser, and the page's cells driven by the real page rules. */
    const rig = (home: string, size: [number, number]) => {
      FakeView.all = [];
      let windowSize = size;
      const win: RightPanelWindow = { contentView: { addChildView: () => undefined, removeChildView: () => undefined }, getContentSize: () => windowSize, on: () => undefined, isDestroyed: () => false };
      const browser = new FakeBrowser();
      const scripts: string[] = [];
      let app: Rect | null = null;
      const stateDir = join(ctx.universeRoot, home);
      mkdirSync(stateDir, { recursive: true });
      const panel = new RightPanel({
        electron, window: win, appView: { setBounds: (r) => { app = r; } }, appPage: { executeJavaScript: async (code) => { scripts.push(code); return undefined; } },
        browser, stateDir, log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'), policy: cellsPolicy,
      });
      panel.setProject({ key: 'p1', name: 'p1', folder: null });
      // The page: chat + one terminal (the cell that asks for the browser).
      let cells: CellState = openCell(defaultCellState(policy, (k) => (k === 'chat' ? 'chat-main' : k)), { id: 't1', kind: 'terminal', terminalId: 'split-1', launcher: 'claude' }, policy);
      const pageSync = (): void => {
        const last = [...scripts].reverse().find((code) => code.includes('elanous:cells-native'));
        const native = last ? parseNativeCellsState(JSON.parse(NATIVE_RE.exec(last)![1]!)) : null;
        if (native) cells = reconcileNativeCells(cells, native, policy, 'chat-main');
        const [w, h] = windowSize;
        const layout = cellLayout(policy, cells, w, h, { sidebar: false, windowWidth: w });
        const box = (id: string) => { const s = layout.slots.find((slot) => slot.id === id); return s ? { x: s.x, y: s.y, width: s.w, height: s.h } : null; };
        panel.appConsole(`elanous-cells rects ${JSON.stringify({ browser: box(BROWSER_CELL_ID), files: box(FILES_CELL_ID) })}`);
      };
      return {
        panel, browser, scripts, pageSync,
        app: () => app, cells: () => cells, setCells: (next: CellState) => { cells = next; },
        resize: (next: [number, number]) => { windowSize = next; panel.layout(); },
        layout: () => cellLayout(policy, cells, windowSize[0], windowSize[1], { sidebar: false, windowWidth: windowSize[0] }),
        filesView: () => FakeView.all.find((v) => v.webContents.loaded.some((l) => l.endsWith('files-pane.html'))) ?? null,
      };
    };

    // 1 · empty browser: remembered open with no page → not reopened after a restart.
    {
      const first = rig('home-empty', [2560, 1400]);
      first.browser.page = true;
      first.panel.command({ cmd: 'show', pane: 'browser' });
      const again = rig('home-empty', [2560, 1400]); // a restart: the memory says open, the new browser has no page
      check('empty browser is not reopened on restore', { open: again.browser.open }, { open: false });
    }

    // 2 · the page says hello: right panel closed = the app view keeps the whole window.
    const r = rig('home-cells', [2560, 1400]);
    r.panel.appConsole('elanous-cells hello');
    r.pageSync();
    check('cells mode: app view = whole window, no strip, no browser rect', { app: r.app(), browserRect: r.browser.rect, cells: r.cells().cells.map((c) => c.id) },
      { app: { x: 0, y: 0, width: 2560, height: 1400 }, browserRect: null, cells: ['chat-main', 't1'] });

    // 3 · the browser opens with a page (the terminal asked): 2560 dual focus, the native view on the cell's box.
    r.browser.page = true;
    r.panel.command({ cmd: 'show', pane: 'browser' });
    r.pageSync();
    const wide = r.layout();
    const right = wide.slots.find((s) => s.id === BROWSER_CELL_ID)!;
    check('2560: dual focus — terminal left, browser right · view on the cell', {
      roles: wide.slots.map((s) => `${s.role}:${s.id}`), view: r.browser.rect, app: r.app(),
    }, {
      roles: ['dual-left:t1', `dual-right:${BROWSER_CELL_ID}`], view: { x: right.x, y: right.y, width: right.w, height: right.h }, app: { x: 0, y: 0, width: 2560, height: 1400 },
    });

    // 4 · 1440: the browser takes the focus slot; the terminal heads the strip.
    r.resize([1440, 900]);
    r.pageSync();
    const mid = r.layout();
    const slot = mid.slots[0]!;
    check('1440: browser focus · view on the focus cell · the asking terminal heads the strip', {
      roles: mid.slots.map((s) => `${s.role}:${s.id}`), head: mid.strip?.items[0]?.id, view: r.browser.rect,
    }, { roles: [`focus:${BROWSER_CELL_ID}`], head: 't1', view: { x: slot.x, y: slot.y, width: slot.w, height: slot.h } });

    // 5 · the agent drives: 2560 pins the terminal left; the end goes back.
    r.resize([2560, 1400]);
    r.setCells(focusCell(r.cells(), 'chat-main'));
    r.pageSync();
    r.browser.driving = true;
    r.panel.stateChanged();
    r.pageSync();
    check('driving: the asking cell pinned left of the browser', r.layout().slots.map((s) => `${s.role}:${s.id}`), ['dual-left:chat-main', `dual-right:${BROWSER_CELL_ID}`]);
    r.browser.driving = false;
    r.panel.stateChanged();
    r.pageSync();
    check('driving ends: the focus goes back', { focus: r.cells().focus, driving: r.cells().driving }, { focus: 'chat-main', driving: null });

    // 5b · the driver is named: the terminal t1's agent drives (its tool call named split-1) while the person is in the chat
    //      → t1 is pinned, not the chat; a grid view steps aside for the drive and comes back after.
    r.setCells(toggleGrid(focusCell(r.cells(), 'chat-main')));
    r.pageSync();
    r.browser.driving = true;
    r.browser.driver = 'split-1';
    r.panel.stateChanged();
    r.pageSync();
    check('named driver pinned (not the focused chat) · grid steps aside', { view: r.layout().view, roles: r.layout().slots.map((s) => `${s.role}:${s.id}`) },
      { view: 'focus', roles: ['dual-left:t1', `dual-right:${BROWSER_CELL_ID}`] });
    r.browser.driving = false;
    r.browser.driver = null;
    r.panel.stateChanged();
    r.pageSync();
    check('drive over: the grid is back', r.layout().view, 'grid');
    r.setCells(toggleGrid(r.cells()));
    r.pageSync();

    // 6 · ⇧⌘O pop-out from the cell header: out of the layout, no native rect · Show Browser docks it back.
    r.panel.appConsole('elanous-cells popout');
    r.pageSync();
    check('pop-out: the browser cell leaves the layout', { absent: r.layout().absent, view: r.browser.rect }, { absent: [{ id: BROWSER_CELL_ID, why: 'popped-out' }], view: null });
    r.panel.appConsole('elanous-cells open browser');
    r.pageSync();
    check('dock back: a browser cell again', r.cells().cells.some((c) => c.id === BROWSER_CELL_ID && !c.poppedOut), true);

    // 7 · close from the page; files as a cell.
    r.panel.appConsole('elanous-cells close browser');
    r.pageSync();
    check('closing the browser cell closes the browser', { open: r.browser.open, cell: r.cells().cells.some((c) => c.id === BROWSER_CELL_ID) }, { open: false, cell: false });
    r.panel.appConsole('elanous-cells open files');
    r.pageSync();
    const filesSlot = r.layout().slots.find((s) => s.id === FILES_CELL_ID);
    check('files: a cell, its view on the cell box', { slot: !!filesSlot, view: r.filesView()?.bounds ?? null },
      { slot: true, view: filesSlot ? { x: filesSlot.x, y: filesSlot.y, width: filesSlot.w, height: filesSlot.h } : null });

    // 7b · the page reloads (a full navigation): cell mode ends until the new page says hello — an older page keeps the panel.
    r.panel.appConsole('elanous-cells close files');
    r.panel.command({ cmd: 'show', pane: 'browser' });
    r.panel.appNavigated();
    const appAfterReload = (r.app() as Rect | null)?.width ?? 2560;
    check('page reload: the right panel is back until hello (app narrower · browser beside it)',
      { narrower: appAfterReload < 2560, browserBeside: (r.browser.rect?.x ?? 0) >= appAfterReload }, { narrower: true, browserBeside: true });
    r.panel.appConsole('elanous-cells hello');
    check('hello again: the app keeps the whole window', (r.app() as Rect | null)?.width, 2560);

    // 7c · at the cell limit the browser still gets its cell.
    {
      let full = r.cells();
      for (let i = 0; full.cells.length < policy.cells.maxCells; i++) full = openCell(full, { id: `x${i}`, kind: 'terminal', terminalId: `split-x${i}`, launcher: 'shell' }, policy);
      const withBrowser = reconcileNativeCells({ ...full, cells: full.cells.filter((c) => c.id !== BROWSER_CELL_ID) }, { browser: { open: true, poppedOut: false, driving: false }, files: { open: false } }, policy, 'chat-main');
      check('cell limit: the native browser still gets its cell', withBrowser.cells.some((c) => c.id === BROWSER_CELL_ID), true);
    }

    // 7d · DESKTOP-BROWSER-TAB-SWITCH invariant with the REAL BrowserPane: the browser cell folds to the strip (no rect) and
    //      comes back to the focus slot → the shown page is on screen in that same pass (never only the toolbar).
    {
      const b = browserRig(join(ctx.universeRoot, 'home-real'));
      const win: RightPanelWindow = { get contentView() { return b.mainRoot as unknown as RightPanelWindow['contentView']; }, getContentSize: () => [2560, 1400], on: () => undefined, isDestroyed: () => false };
      const el = { WebContentsView: class extends RealPaneView { constructor(o: { webPreferences: Record<string, unknown> }) { super(o); b.views.push(this); } }, shell: { showItemInFolder: () => undefined, openPath: async () => '' } } as unknown as RightPanelElectron;
      mkdirSync(join(ctx.universeRoot, 'home-real', 'ud'), { recursive: true });
      const p = new RightPanel({ electron: el, window: win, appView: { setBounds: () => undefined }, appPage: { executeJavaScript: async () => undefined }, browser: b.pane, stateDir: join(ctx.universeRoot, 'home-real', 'ud'), log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'), policy: cellsPolicy });
      p.appConsole('elanous-cells hello');
      b.pane.openForPerson('https://mail.example/');
      const page = b.views[1]!;
      const cellBox = { x: 1200, y: 30, width: 1000, height: 1300 };
      const seen: string[] = [];
      for (let i = 0; i < 10; i++) {
        p.appConsole(`elanous-cells rects ${JSON.stringify({ browser: null, files: null })}`); // folded to the strip
        const off = page.parent === null;
        p.appConsole(`elanous-cells rects ${JSON.stringify({ browser: { ...cellBox, x: cellBox.x + i }, files: null })}`); // back in the focus slot
        const kids = page.parent?.children ?? [];
        const on = page.parent !== null && kids.indexOf(toolbarOf(b)) > kids.indexOf(page) && page.bounds?.x === cellBox.x + i;
        seen.push(off && on ? 'ok' : `#${i} off=${off} on=${on}`);
      }
      check('browser cell strip ⇄ focus ×10: the page is on the cell box at once', seen, Array(10).fill('ok'));
    }

    // 7e · the shipped policy (replaced_by_cells: false): a hello does not take the side panel away — a menu «show browser»
    //      stays beside the app and the page is told of no browser cell (the main-area cell is the rail's: desktop-browser-hosts).
    {
      let keepApp: Rect | null = null;
      const keepScripts: string[] = [];
      const keepBrowser = new FakeBrowser();
      keepBrowser.page = true;
      const keep = new RightPanel({
        electron, window: { contentView: { addChildView: () => undefined, removeChildView: () => undefined }, getContentSize: () => [1440, 900], on: () => undefined, isDestroyed: () => false },
        appView: { setBounds: (rect) => { keepApp = rect; } }, appPage: { executeJavaScript: async (code) => { keepScripts.push(code); return undefined; } }, browser: keepBrowser,
        stateDir: join(ctx.universeRoot, 'home-keep'), log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'),
      });
      keep.appConsole('elanous-cells hello');
      keep.command({ cmd: 'show', pane: 'browser' });
      const keepW = (keepApp as Rect | null)?.width ?? 0;
      const lastNative = [...keepScripts].reverse().find((code) => code.includes('elanous:cells-native'));
      const told = lastNative ? parseNativeCellsState(JSON.parse(NATIVE_RE.exec(lastNative)![1]!)) : null;
      check('shipped policy: after a hello the side panel keeps a menu-opened browser · no browser cell', {
        replaced: shipped.right.replacedByCells, host: keep.currentBrowserHost(), narrower: keepW < 1440, beside: (keepBrowser.rect?.x ?? 0) >= keepW, cellOpen: told?.browser.open ?? null,
      }, { replaced: false, host: 'side', narrower: true, beside: true, cellOpen: false });
    }

    // 8 · an older page (no hello): the right panel as before.
    {
      const old = rig('home-old', [1440, 900]);
      old.browser.page = true;
      old.panel.command({ cmd: 'show', pane: 'browser' });
      const appW = (old.app() as Rect | null)?.width ?? 0;
      check('no hello: the old right panel keeps working', { narrower: appW < 1440, browserBesideApp: (old.browser.rect?.x ?? 0) >= appW }, { narrower: true, browserBesideApp: true });
    }

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
