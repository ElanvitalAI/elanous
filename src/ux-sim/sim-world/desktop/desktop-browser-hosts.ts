// DESKTOP-BROWSER-HOSTS (대표 12-06 18:3x «한 브라우저 · 세 자리» ⊕ DESKTOP-SHELL-REDESIGN §6 «the side panel stays: Browser · Files ·
// Memo · Work» · ELANOUS-BROWSER §11) — sim scene over the REAL RightPanel (Electron main) with the SHIPPED panels policy
// (right.replaced_by_cells as graphs/policies/desktop-panels-layout.yaml says — nothing injected), the REAL cells wire
// (apps/desktop/src/cell-host.ts), the REAL BrowserPane (fake Electron views that really move between the main window and a
// pop-out window, one cookie jar per partition) and the REAL page rules (src/maturity/desktop-cell-layout.ts ·
// desktop-browser-rail.ts). One browser, three hosts: ① a main-area cell (the rail) ② the side panel's Browser tab ③ its own
// window; switching hosts MOVES the same views.
// Done-when: the shipped policy keeps the side panel (replaced_by_cells: false) and a page hello still makes cells possible.
// Done-when: a person's browser opens in the side panel (beside the app view) and the page draws no browser cell.
// Done-when: rail «Browser» → the main-area cell: the same page view on the cell's box, nothing new created, the strip's
//            Browser tab back to «+ Browser».
// Done-when: the side panel's Browser tab → the side panel again, the page's browser cell goes.
// Done-when: pop-out from the side panel → its window (the page is told of no cell) · Dock back → the side panel.
// Done-when: pop-out from the cell → its window (the cell shows «popped out») · Dock back → the cell, not the side panel.
// Done-when: Files follow the same rule — the menu / strip open them in the side panel, the page's «open files» makes a files cell.
// Done-when: across all three hosts: the same view objects, the same tabs, the same history (no reload), the sign-in kept.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { RightPanel, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { panelsLayoutPolicy } from '../../../../apps/desktop/src/panels-layout.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { BROWSER_CELL_ID, FILES_CELL_ID, cellLayout, defaultCellState, focusCell, openCell, parseDesktopCellLayout, parseNativeCellsState, reconcileNativeCells, type CellState } from '../../../maturity/desktop-cell-layout.js';
import { railBrowserRequest, settleRailBrowser } from '../../../maturity/desktop-browser-rail.js';
import type { SimWorldScenario } from '../types.js';
import { FakeView as RealPaneView, jars, rig as browserRig } from './fake-desktop-browser.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
/** The page's chat cell id (apps/pwa/src/lib/cell-layout.ts CHAT_CELL_ID). */
const CHAT_CELL_ID = 'chat-main';
const NATIVE_RE = /detail: (\{.*\}) \}\)\)$/;
type Box = { x: number; y: number; width: number; height: number };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-HOSTS',
  title: 'One browser, three hosts — rail → main-area cell · side tab → side panel · pop-out → window · dock back → where it came from — same views, tabs, history, sign-in',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    jars.clear();

    const shipped = panelsLayoutPolicy();
    const layoutPolicy = parseDesktopCellLayout(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')));
    const browserPolicy = desktopBrowserPolicy();
    const home = join(ctx.universeRoot, 'home-hosts');
    mkdirSync(join(home, 'ud'), { recursive: true });
    const b = browserRig(home);
    const size: [number, number] = [1440, 900];
    const win: RightPanelWindow = { get contentView() { return b.mainRoot as unknown as RightPanelWindow['contentView']; }, getContentSize: () => size, on: () => undefined, isDestroyed: () => false };
    /** The right panel's own views (strip · files · dividers), apart from the browser's. */
    const panelViews: RealPaneView[] = [];
    const electron = { WebContentsView: class extends RealPaneView { constructor(o: { webPreferences: Record<string, unknown> }) { super(o); panelViews.push(this); } }, shell: { showItemInFolder: () => undefined, openPath: async () => '' } } as unknown as RightPanelElectron;
    const scripts: string[] = [];
    let app: Box = { x: 0, y: 0, width: size[0], height: size[1] };
    const panel = new RightPanel({
      electron, window: win, appView: { setBounds: (rect) => { app = rect; } }, appPage: { executeJavaScript: async (code: string) => { scripts.push(code); return undefined; } },
      browser: b.pane, stateDir: join(home, 'ud'), log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'),
    });
    panel.setProject({ key: 'p1', name: 'p1', folder: null });

    // The page: chat + one terminal, the REAL cell rules; it folds main's word into its cells and says where the views go.
    let cells: CellState = openCell(defaultCellState(layoutPolicy, (k) => (k === 'chat' ? CHAT_CELL_ID : k)), { id: 't1', kind: 'terminal', terminalId: 'split-1', launcher: 'claude' }, layoutPolicy);
    let awaiting = false;
    const send = (line: string): void => { panel.appConsole(`elanous-cells ${line}`); };
    const slotOf = (id: string): Box | null => {
      const slot = cellLayout(layoutPolicy, cells, app.width, app.height, { sidebar: false, windowWidth: app.width }).slots.find((s) => s.id === id);
      return slot ? { x: slot.x, y: slot.y, width: slot.w, height: slot.h } : null;
    };
    const box = (): Box | null => slotOf(BROWSER_CELL_ID);
    const told = () => {
      const last = [...scripts].reverse().find((code) => code.includes('elanous:cells-native'));
      return last ? parseNativeCellsState(JSON.parse(NATIVE_RE.exec(last)![1]!)) : null;
    };
    const pageSync = (depth = 0): void => {
      const before = scripts.length;
      const native = told();
      if (native) {
        const settled = settleRailBrowser(reconcileNativeCells(cells, native, layoutPolicy, CHAT_CELL_ID), awaiting);
        cells = settled.state;
        awaiting = settled.awaitingFocus;
      }
      send(`rects ${JSON.stringify({ browser: box(), files: slotOf(FILES_CELL_ID) })}`);
      if (scripts.length !== before && depth < 4) pageSync(depth + 1);
    };
    const railClick = (): string | null => {
      const step = railBrowserRequest(cells);
      cells = step.state;
      awaiting = step.awaitingFocus;
      if (step.line) send(step.line);
      pageSync();
      return step.line;
    };
    /** The strip above the side panel: a click navigates to elanous-panel://… (right-panel-strip.html). */
    const strip = (): RealPaneView | null => panelViews.find((v) => v.webContents.listeners.has('will-navigate')) ?? null;
    const stripClick = (cmd: string, pane: string): void => { strip()?.webContents.emit('will-navigate', { preventDefault: () => undefined }, `elanous-panel://${cmd}?u=${pane}`); };
    /** The right panel's Files view (the second view that takes elanous-files:// navigations, after the strip). */
    const filesView = (): RealPaneView | null => panelViews.filter((v) => v.webContents.listeners.has('will-navigate'))[1] ?? null;
    const browserCell = () => cells.cells.find((c) => c.id === BROWSER_CELL_ID) ?? null;

    // 1 · the shipped policy keeps the side panel; the page says hello (cells possible).
    send('hello');
    pageSync();
    check('shipped policy: side panel stays (replaced_by_cells false) · browser host = side', { replaced: shipped.right.replacedByCells, host: panel.currentBrowserHost() }, { replaced: false, host: 'side' });

    // 2 · the person opens a site (sign-in, a second tab, history): the side panel, beside the app view; no browser cell.
    b.pane.openForPerson('https://mail.example/');
    const mail = b.views.find((v) => v.webContents.url === 'https://mail.example/')!;
    mail.webContents.session.cookies.set('mail.example:SID', 'signed-in');
    void mail.webContents.loadURL('https://mail.example/inbox');
    b.pane.newPersonTab('https://docs.example/');
    b.pane.selectPersonTab(0);
    pageSync();
    const pages = () => b.views.filter((v) => /^https:/.test(v.webContents.url) && !v.webContents.isDestroyed()).map((v) => v.webContents.url).sort();
    const viewCount = b.views.length;
    const history = [...mail.webContents.loads];
    const tabs = pages();
    check('side: the browser beside the app view · page told no cell', {
      host: panel.currentBrowserHost(), inMain: mail.parent === b.mainRoot, beside: (mail.bounds?.x ?? 0) >= app.width, appNarrower: app.width < size[0], cellOpen: told()?.browser.open ?? null, cell: browserCell() !== null, tabs,
    }, { host: 'side', inMain: true, beside: true, appNarrower: true, cellOpen: false, cell: false, tabs: ['https://docs.example/', 'https://mail.example/inbox'] });

    // 3 · rail «Browser» → the main-area cell: the same view moves onto the cell's box; the app keeps the whole window.
    const line3 = railClick();
    check('rail → main-area cell: same view on the cell box · app whole window · nothing new', {
      line: line3, host: panel.currentBrowserHost(), focus: cells.focus, inMain: mail.parent === b.mainRoot, onBox: JSON.stringify(mail.bounds) !== 'null' && mail.bounds?.x === box()?.x && mail.bounds?.width === box()?.width,
      app: app.width, views: b.views.length - viewCount,
    }, { line: 'open browser', host: 'cell', focus: BROWSER_CELL_ID, inMain: true, onBox: true, app: size[0], views: 0 });

    // 4 · the side panel's Browser tab (Files open beside → the strip shows «+ Browser») → back to the side panel.
    panel.command({ cmd: 'show', pane: 'files' });
    pageSync();
    const stripOnScreen = strip()?.parent === b.mainRoot;
    stripClick('tab', 'browser');
    pageSync();
    check('side tab → side panel: same view beside the app · the browser cell goes', {
      stripOnScreen, filesSide: (filesView()?.bounds?.x ?? 0) >= app.width && told()?.files.open === false, host: panel.currentBrowserHost(), inMain: mail.parent === b.mainRoot, beside: (mail.bounds?.x ?? 0) >= app.width, cell: browserCell() !== null, cellOpen: told()?.browser.open ?? null, views: b.views.length - viewCount,
    }, { stripOnScreen: true, filesSide: true, host: 'side', inMain: true, beside: true, cell: false, cellOpen: false, views: 0 });
    panel.command({ cmd: 'hide', pane: 'files' });
    pageSync();

    // 5 · pop-out from the side panel (the toolbar ⧉) → its own window; the page is told of no cell · Dock back → side panel.
    b.pane.togglePopout();
    pageSync();
    const w1 = b.windows[0];
    const out1 = { poppedOut: b.pane.isPoppedOut(), inWindow: !!w1 && mail.parent === w1.contentView, cellOpen: told()?.browser.open ?? null, cellPopped: told()?.browser.poppedOut ?? null };
    b.pane.dockBack();
    pageSync();
    check('side → pop-out → Dock back → side panel', {
      out: out1, poppedOut: b.pane.isPoppedOut(), host: panel.currentBrowserHost(), inMain: mail.parent === b.mainRoot, beside: (mail.bounds?.x ?? 0) >= app.width, cell: browserCell() !== null,
    }, { out: { poppedOut: true, inWindow: true, cellOpen: false, cellPopped: false }, poppedOut: false, host: 'side', inMain: true, beside: true, cell: false });

    // 6 · rail → cell, then pop-out from the cell header → its window (the cell shows «popped out») · Dock back → the cell.
    cells = focusCell(cells, 't1');
    railClick();
    send('popout');
    pageSync();
    const w2 = b.windows[1];
    const out2 = { poppedOut: b.pane.isPoppedOut(), inWindow: !!w2 && mail.parent === w2.contentView, cellPopped: browserCell()?.poppedOut ?? null, slot: box() };
    b.pane.dockBack();
    pageSync();
    check('cell → pop-out → Dock back → the cell (not the side panel)', {
      out: out2, poppedOut: b.pane.isPoppedOut(), host: panel.currentBrowserHost(), inMain: mail.parent === b.mainRoot, onBox: mail.bounds?.x === box()?.x && mail.bounds?.width === box()?.width, app: app.width,
    }, { out: { poppedOut: true, inWindow: true, cellPopped: true, slot: null }, poppedOut: false, host: 'cell', inMain: true, onBox: true, app: size[0] });

    // 6b · Files follow the same rule: the page's cell strip «Files» (open files) = a files cell, its view on the cell box.
    send('open files');
    pageSync();
    const filesSlot = slotOf(FILES_CELL_ID);
    check('page «open files» → a files cell (not the side panel)', {
      told: told()?.files.open ?? null, cell: cells.cells.some((c) => c.id === FILES_CELL_ID), onBox: filesSlot !== null && JSON.stringify(filesView()?.bounds) === JSON.stringify(filesSlot), app: app.width,
    }, { told: true, cell: true, onBox: true, app: size[0] });
    send('close files');
    pageSync();

    // 7 · across every move: the same view objects, tabs, history (no reload), partition and sign-in.
    check('one BrowserPane across all three hosts: same views · tabs · history · sign-in', {
      views: b.views.length - viewCount, destroyed: mail.webContents.isDestroyed(), tabs: pages(), history: mail.webContents.loads, partition: mail.webContents.session.partition, cookie: mail.webContents.session.cookies.get('mail.example:SID'),
    }, { views: 0, destroyed: false, tabs, history, partition: browserPolicy.pane.partition, cookie: 'signed-in' });

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
