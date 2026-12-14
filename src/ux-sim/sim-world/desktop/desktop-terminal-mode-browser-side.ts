// DESKTOP-TERMINAL-MODE-BROWSER-SIDE (대표 12-08 00:2x «터미널 모드 브라우저 = 오른쪽 사이드» · DESKTOP-SHELL-REDESIGN §4f) — sim
// scene over the REAL CellShell (Terminal mode, the shipped graphs/policies/desktop-layout.yaml), the REAL RightPanel (Electron
// main, shipped panels policy), the REAL cells wire (apps/desktop/src/cell-host.ts) and the REAL BrowserPane (fake Electron
// views). Synthetic events only. The rail's 🌐 is DESKTOP-BROWSER-FULL's (the whole window); this scene covers the openers
// inside the mode: the cell bar «Browser», ⌘⇧B, an agent's browser, the older desktop's fallback line, «Open as cell».
// Done-when: policy modes.terminal.browser_host = side (clamped: anything but «cell» = side).
// Done-when: Terminal mode · 3 terminal cells · focus X → the cell bar «Browser» says «open browser side» (+ the older
//            desktop's line until main says it reads it) · the cells' roles and the focus are unchanged.
// Done-when: main: «open browser side» → the side panel (docked at the page's right-bottom box) · no browser cell · ⌘⇧B and an
//            agent's open land there too · the centre layout (cellLayout over the page's cells) identical before / after.
// Done-when: an older main (no cells wire) → its widget line opens the side browser (the same place).
// Done-when: «Open as cell» → the existing cell path (a focused browser cell).
// Done-when: popped out → the cell bar «Browser» docks it back to the side, not a cell.
// Done-when: the browser already a docked cell → «Browser» moves that same browser to the side; the other cells and the
//            focus (checked on the real page) come back as they were.
// Done-when: a main that speaks the cells wire but not «side» (no `opensSide` in its answer) with the browser hosted in its
//            cell and popped out: «Browser» sends the cell line that main acts on — the same browser docks back into the
//            window (never left in its own window · never a dead click). No line that main reads moves its host to the side
//            (it ignores «side»; its widget «expand» keeps the host), so its cell is where it comes back; with its browser
//            not in a cell → the side line + its widget line → its side browser.
// Done-when: 2560 · 1440 · 1024.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { RightPanel, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { parseCellsLine } from '../../../../apps/desktop/src/cell-host.js';
import { parseBrowserWidgetLine } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { terminalBrowserHost } from '../../../../apps/pwa/src/lib/desktop-sides.js';
import { REQUEST_TERMINALS_EVENT } from '../../../../apps/pwa/src/lib/desktop-space.js';
import { BROWSER_CELL_ID, cellLayout, defaultCellState, focusCell, openCell, parseDesktopCellLayout, parseNativeCellsState, reconcileNativeCells, type CellState } from '../../../maturity/desktop-cell-layout.js';
import { browserOpenConsoleLines } from '../../../maturity/desktop-browser-rail.js';
import type { SimWorldScenario } from '../types.js';
import { FakeView as RealPaneView, jars, rig as browserRig } from './fake-desktop-browser.js';
import { renderPwa } from './overview-render.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const CHAT_CELL_ID = 'chat-main';
const NATIVE_RE = /detail: (\{.*\}) \}\)\)$/;
const OLD_LINE = 'elanous-browser-widget {"kind":"expand"}';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-TERMINAL-MODE-BROWSER-SIDE',
  title: 'Terminal mode opens the browser on the right side — the cells keep their layout and focus; only «Open as cell» puts it in the centre',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    const yamlText = readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8');
    const layoutPolicy = parseDesktopCellLayout(parse(yamlText));
    check('policy: modes.terminal.browser_host = side · clamped', {
      shipped: (parse(yamlText) as { modes?: { terminal?: { browser_host?: unknown } } }).modes?.terminal?.browser_host, read: terminalBrowserHost(), cell: terminalBrowserHost('cell'), odd: terminalBrowserHost('centre'), none: terminalBrowserHost(undefined),
    }, { shipped: 'side', read: 'side', cell: 'cell', odd: 'side', none: 'side' });

    // ── Part A · the page (real CellShell): Terminal mode with 3 terminal cells ──
    const wire: string[] = [];
    const realInfo = console.info;
    console.info = (...args: unknown[]) => { wire.push(args.map(String).join(' ')); };
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({}), {
      desktopSpaces: true, children: 'Conversation content', navigation: () => 'session-tree',
    }, { sessionId: 'conv-1', url: 'http://device/app/chat/?project=demo' });
    try {
      const doc = page.doc;
      const byEl = (id: string) => doc.querySelector(`[data-el="${id}"]`) as HTMLElement | null;
      const click = async (el: HTMLElement | null): Promise<string[]> => {
        const before = wire.length;
        await page.act(() => { el?.click(); });
        return wire.slice(before).filter((l) => l.startsWith('elanous-cells open') || parseBrowserWidgetLine(l) !== null);
      };
      // JSDOM has no layout: the cell area measures as a 1600×860 centre (so the cells get slots and a focus).
      Object.defineProperty(page.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1600 });
      Object.defineProperty(page.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 860 });
      page.window.dispatchEvent(new page.window.Event('resize'));
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent(REQUEST_TERMINALS_EVENT, { detail: { count: 3 } })); });
      await page.settle();
      const roles = () => [...doc.querySelectorAll('[data-cell-kind]')].map((el) => `${el.getAttribute('data-cell-kind')}:${el.getAttribute('data-cell-role')}`).sort();
      // The person focuses the second terminal (X) on the real page.
      const focused = () => doc.querySelector('[data-cell-focused="true"]')?.getAttribute('data-cell') ?? null;
      const terminalIds = [...doc.querySelectorAll('[data-cell-kind="terminal"]')].map((el) => el.getAttribute('data-cell'));
      const focusX = terminalIds[1] ?? null;
      await page.act(() => {
        const el = doc.querySelector(`[data-cell="${focusX}"]`) as HTMLElement | null;
        el?.dispatchEvent(new page.window.MouseEvent('pointerdown', { bubbles: true }));
        el?.click();
      });
      check('page · three terminal cells · the person focused the second one (X)', { terminals: terminalIds.length, focus: focused() === focusX && focusX !== null }, { terminals: 3, focus: true });
      const before = roles();
      const button = byEl('desktop.cells.browser');
      const first = await click(button);
      check('page · cell bar «Browser» (no answer from main yet): the side line + the older desktop line · host side · cells unchanged', {
        host: button?.getAttribute('data-browser-host') ?? null, lines: first, cells: roles(), terminals: before.filter((r) => r.startsWith('terminal:')).length,
        focus: focused() === focusX,
      }, { host: 'side', lines: ['elanous-cells open browser side', OLD_LINE], cells: before, terminals: 3, focus: true });
      // Main answers (it reads «side»): from now on the side line alone.
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:cells-native', { detail: { browser: { open: false, poppedOut: false, driving: false, title: '', driver: '' }, files: { open: false }, opensSide: true } })); });
      const second = await click(byEl('desktop.cells.browser'));
      // Main opened it at the side: its answer says the browser is not in a cell.
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:cells-native', { detail: { browser: { open: false, poppedOut: false, driving: false, title: 'Inbox', driver: '' }, files: { open: false }, opensSide: true } })); });
      await page.settle();
      check('page · main reads «side»: the side line alone · after main\'s answer the cells and the focus (X) are as they were', { lines: second, cells: roles(), focus: focused() === focusX }, { lines: ['elanous-cells open browser side'], cells: before, focus: true });
      const asCell = await click(byEl('desktop.cells.browser-as-cell'));
      check('page · «Open as cell»: the existing cell line', asCell, ['elanous-cells open browser']);
      // The browser is now a docked cell: «Browser» still shows (side host) and moves that same browser to the right side;
      // once main reports it out of the cell, the browser cell leaves and the terminals are back where they were, X focused.
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:cells-native', { detail: { browser: { open: true, poppedOut: false, driving: false, title: 'Inbox', driver: '' }, files: { open: false }, opensSide: true } })); });
      await page.settle();
      const asCellState = { browserCell: doc.querySelector('[data-cell="browser"], [data-cell-kind="browser"]') !== null, button: byEl('desktop.cells.browser') !== null };
      const toSide = await click(byEl('desktop.cells.browser'));
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:cells-native', { detail: { browser: { open: false, poppedOut: false, driving: false, title: 'Inbox', driver: '' }, files: { open: false }, opensSide: true } })); });
      await page.settle();
      check('page · browser as a docked cell → «Browser» → the side line · the browser cell leaves · cells and focus X as before', {
        asCellState, lines: toSide, browserCell: doc.querySelector('[data-cell-kind="browser"]') !== null, cells: roles(), focus: focused() === focusX,
      }, { asCellState: { browserCell: true, button: true }, lines: ['elanous-cells open browser side'], browserCell: false, cells: before, focus: true });
      // A main that speaks the cells wire but not «side» (its answer has no `opensSide`), its cell hosting the browser,
      // popped out: «Browser» sends the cell line alone (that main ignores «side» and its widget line keeps the host).
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent('elanous:cells-native', { detail: { browser: { open: false, poppedOut: true, driving: false, title: '', driver: '' }, files: { open: false } } })); });
      await page.settle();
      const midMain = await click(byEl('desktop.cells.browser'));
      check('page · main without «side», its cell browser popped out: the cell line it acts on · cells unchanged', { lines: midMain, terminals: roles().filter((r) => r.startsWith('terminal:')).length }, { lines: ['elanous-cells open browser'], terminals: 3 });
    } finally {
      console.info = realInfo;
      await page.close();
    }
    check('wire: main parses «open browser side» (a side host) · «open browser» stays the cell path', {
      side: parseCellsLine('elanous-cells open browser side'), cell: parseCellsLine('elanous-cells open browser'),
      lines: {
        answered: browserOpenConsoleLines(true, 'side', { opensSide: true }), unknown: browserOpenConsoleLines(true, 'side'),
        midInCell: browserOpenConsoleLines(true, 'side', { browserInCell: true }), old: browserOpenConsoleLines(false, 'side'), cell: browserOpenConsoleLines(true),
      },
    }, {
      side: { kind: 'open', pane: 'browser', host: 'side' }, cell: { kind: 'open', pane: 'browser' },
      lines: {
        answered: ['elanous-cells open browser side'], unknown: ['elanous-cells open browser side', OLD_LINE],
        midInCell: ['elanous-cells open browser'], old: ['elanous-cells open browser side', OLD_LINE], cell: ['elanous-cells open browser'],
      },
    });

    // ── Part B · the desktop main (real RightPanel + BrowserPane), Terminal mode, at three widths ──
    for (const width of [2560, 1440, 1024]) {
      jars.clear();
      const home = join(ctx.universeRoot, `home-term-side-${width}`);
      mkdirSync(join(home, 'ud'), { recursive: true });
      const b = browserRig(home);
      const size: [number, number] = [width, 900];
      const win: RightPanelWindow = { get contentView() { return b.mainRoot as unknown as RightPanelWindow['contentView']; }, getContentSize: () => size, on: () => undefined, isDestroyed: () => false };
      const electron = { WebContentsView: RealPaneView, shell: { showItemInFolder: () => undefined, openPath: async () => '' } } as unknown as RightPanelElectron;
      const scripts: string[] = [];
      let app = { x: 0, y: 0, width, height: 900 };
      const panel = new RightPanel({
        electron, window: win, appView: { setBounds: (rect) => { app = rect; } }, appPage: { executeJavaScript: async (code: string) => { scripts.push(code); return undefined; } },
        browser: b.pane, stateDir: join(home, 'ud'), log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'),
      });
      panel.setProject({ key: 'p1', name: 'p1', folder: null });
      // The page: Terminal mode, 3 terminals, focus on the second (X); its right-bottom box docks the side panel.
      const mint = (k: string) => (k === 'chat' ? CHAT_CELL_ID : k);
      let cells: CellState = defaultCellState(layoutPolicy, mint);
      for (const id of ['t1', 't2', 't3']) cells = openCell(cells, { id, kind: 'terminal', terminalId: `split-${id}`, launcher: 'claude' }, layoutPolicy);
      cells = focusCell({ ...cells, cells: cells.cells.filter((c) => c.kind !== 'chat') }, 't2');
      const center = { w: Math.round(width * 0.64), h: 860 };
      const dock = { x: center.w, y: 420, width: width - center.w, height: 480 };
      const told = () => {
        const last = [...scripts].reverse().find((code) => code.includes('elanous:cells-native'));
        return last ? JSON.parse(NATIVE_RE.exec(last)![1]!) as Record<string, unknown> : null;
      };
      const pageSync = (): void => {
        const native = told() ? parseNativeCellsState(told()) : null;
        if (native) cells = reconcileNativeCells(cells, native, layoutPolicy, CHAT_CELL_ID);
        const slot = cellLayout(layoutPolicy, cells, center.w, center.h, { sidebar: false, windowWidth: width }).slots.find((s) => s.id === BROWSER_CELL_ID);
        panel.appConsole(`elanous-cells rects ${JSON.stringify({ browser: slot ? { x: slot.x, y: slot.y, width: slot.w, height: slot.h } : null, files: null })}`);
      };
      const centreLayout = () => JSON.stringify(cellLayout(layoutPolicy, cells, center.w, center.h, { sidebar: false, windowWidth: width }));
      panel.appConsole(`[desktop-mode-panel] ${dock.x},${dock.y},${dock.width},${dock.height}`);
      panel.appConsole('elanous-cells hello');
      pageSync();
      const layoutBefore = centreLayout();
      const inDock = () => b.pane.isOpen() && !b.pane.isPoppedOut() && (b.views.some((v) => v.parent === b.mainRoot && /^https:|about:/.test(v.webContents.url) && (v.bounds?.x ?? -1) >= dock.x && (v.bounds?.y ?? -1) >= dock.y));
      const sideState = () => ({ host: panel.currentBrowserHost(), open: b.pane.isOpen(), inDock: inDock(), cell: cells.cells.some((c) => c.id === BROWSER_CELL_ID), focus: cells.focus, layoutSame: centreLayout() === layoutBefore, appWhole: app.width === width });
      const onSide = { host: 'side', open: true, inDock: true, cell: false, focus: 't2', layoutSame: true, appWhole: true };

      // (a) the cell bar «Browser» → «open browser side»
      b.pane.openForPerson('https://mail.example/');
      b.pane.hide();
      pageSync();
      panel.appConsole('elanous-cells open browser side');
      pageSync();
      const page0 = b.views.length;
      check(`${width} · cell bar «Browser» → side · cells and focus as they were · main says it reads «side»`, { ...sideState(), opensSide: told()?.opensSide ?? null }, { ...onSide, opensSide: true });
      // ⌘⇧B: close, open again (the Browser menu's toggle) → the side again.
      panel.command({ cmd: 'toggle', pane: 'browser' });
      pageSync();
      const closed = b.pane.isOpen();
      panel.command({ cmd: 'toggle', pane: 'browser' });
      pageSync();
      check(`${width} · ⌘⇧B close / open → side`, { closed, ...sideState() }, { closed: false, ...onSide });
      // An agent's browser (it shows the pane itself) → the side.
      b.pane.hide();
      pageSync();
      b.pane.show(false);
      pageSync();
      check(`${width} · agent opens the browser → side`, sideState(), onSide);

      // (b) popped out → the cell bar «Browser» docks it back to the side (not a cell).
      b.pane.togglePopout();
      pageSync();
      const popped = b.pane.isPoppedOut();
      panel.appConsole('elanous-cells open browser side');
      pageSync();
      check(`${width} · popped out → «Browser» → Dock back to the side`, { popped, poppedNow: b.pane.isPoppedOut(), ...sideState() }, { popped: true, poppedNow: false, ...onSide });

      // (c) «Open as cell» → the existing cell path: a browser cell takes the focus.
      panel.appConsole('elanous-cells open browser');
      pageSync();
      check(`${width} · «Open as cell» → a browser cell (§4e ④ path)`, { host: panel.currentBrowserHost(), cell: cells.cells.some((c) => c.id === BROWSER_CELL_ID), views: b.views.length - page0 }, { host: 'cell', cell: true, views: 0 });
      // The browser is a cell → «Browser» (side) → the same browser moves to the side; the cell leaves, the centre layout and
      // the focus come back as they were.
      panel.appConsole('elanous-cells open browser side');
      pageSync();
      check(`${width} · browser cell → «Browser» → the same browser on the side · centre layout and focus as before`, { ...sideState(), views: b.views.length - page0 }, { ...onSide, views: 0 });

      // (d) an older main (no cells wire): only its widget line acts — BrowserPane.expandFromWidget opens its side browser.
      jars.clear();
      const oldHome = join(ctx.universeRoot, `home-term-side-old-${width}`);
      mkdirSync(join(oldHome, 'ud'), { recursive: true });
      const ob = browserRig(oldHome);
      const oldWin: RightPanelWindow = { get contentView() { return ob.mainRoot as unknown as RightPanelWindow['contentView']; }, getContentSize: () => size, on: () => undefined, isDestroyed: () => false };
      let oldApp = { x: 0, y: 0, width, height: 900 };
      const oldPanel = new RightPanel({
        electron, window: oldWin, appView: { setBounds: (rect) => { oldApp = rect; } }, appPage: { executeJavaScript: async () => undefined },
        browser: ob.pane, stateDir: join(oldHome, 'ud'), log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'),
      });
      oldPanel.setProject({ key: 'p1', name: 'p1', folder: null });
      for (const line of browserOpenConsoleLines(false, 'side')) if (parseBrowserWidgetLine(line)) ob.pane.expandFromWidget();
      check(`${width} · older main: the widget line → its side browser`, { open: ob.pane.isOpen(), host: oldPanel.currentBrowserHost(), beside: oldApp.width < width }, { open: true, host: 'side', beside: true });

      // (e) a main that speaks the cells wire but not «side» (built before this change): it never parsed «open browser side»
      // (that line is dropped here) and routes the widget line to BrowserPane.widgetRequest. Its cell hosts the browser,
      // popped out. The lines the page sends for it (browserOpenConsoleLines with what its answer said) bring the same
      // browser back into the window. That main has no route to the side from the page: even the side line + the widget
      // line end in its cell.
      const midMain = (tag: string) => {
        jars.clear();
        const midHome = join(ctx.universeRoot, `home-term-side-mid-${tag}-${width}`);
        mkdirSync(join(midHome, 'ud'), { recursive: true });
        const mb = browserRig(midHome);
        const midWin: RightPanelWindow = { get contentView() { return mb.mainRoot as unknown as RightPanelWindow['contentView']; }, getContentSize: () => size, on: () => undefined, isDestroyed: () => false };
        const midPanel = new RightPanel({
          electron, window: midWin, appView: { setBounds: () => undefined }, appPage: { executeJavaScript: async () => undefined },
          browser: mb.pane, stateDir: join(midHome, 'ud'), log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'),
        });
        midPanel.setProject({ key: 'p1', name: 'p1', folder: null });
        const feed = (line: string): void => {
          if (parseCellsLine(line)?.kind === 'open' && (parseCellsLine(line) as { host?: string }).host === 'side') return;
          const widget = parseBrowserWidgetLine(line);
          if (widget) { mb.pane.widgetRequest(widget); return; }
          midPanel.appConsole(line);
        };
        feed(`[desktop-mode-panel] ${dock.x},${dock.y},${dock.width},${dock.height}`);
        feed('elanous-cells hello');
        feed(`elanous-cells rects ${JSON.stringify({ browser: { x: 0, y: 0, width: 400, height: 300 }, files: null })}`);
        feed('elanous-cells open browser');
        mb.pane.openForPerson('https://mail.example/');
        mb.pane.togglePopout();
        const views = mb.views.length;
        return { mb, midPanel, feed, views, popped: mb.pane.isPoppedOut(), host: midPanel.currentBrowserHost() };
      };
      const withPath = midMain('path');
      for (const line of browserOpenConsoleLines(true, 'side', { browserInCell: withPath.host === 'cell' && withPath.popped })) withPath.feed(line);
      const without = midMain('before');
      for (const line of ['elanous-cells open browser side', OLD_LINE]) without.feed(line);
      check(`${width} · main without «side», its cell browser popped out → «Browser» docks the same browser back into the window`, {
        start: { popped: withPath.popped, host: withPath.host },
        path: { poppedNow: withPath.mb.pane.isPoppedOut(), open: withPath.mb.pane.isOpen(), host: withPath.midPanel.currentBrowserHost(), views: withPath.mb.views.length - withPath.views },
        sideLines: { poppedNow: without.mb.pane.isPoppedOut(), host: without.midPanel.currentBrowserHost() },
      }, { start: { popped: true, host: 'cell' }, path: { poppedNow: false, open: true, host: 'cell', views: 0 }, sideLines: { poppedNow: false, host: 'cell' } });
    }
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0]! } : { ok: true };
  },
}];
