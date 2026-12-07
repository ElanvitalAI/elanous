// DESKTOP-BROWSER-RAIL (대표 12-06 16:5x «Browser 를 사이드 메뉴에서도 선택 가능하게 — 팝업 브라우저도 있지만 메인 탭(칸)에서
// 바로 보여 주는 것도» · DESKTOP-SHELL-REDESIGN §5h · ELANOUS-BROWSER §11) — sim scene over the REAL RightPanel (Electron
// main), the REAL cells wire (apps/desktop/src/cell-host.ts), the REAL BrowserPane (fake Electron views that really move
// between the main window and a pop-out window, a cookie jar per partition), the REAL page rules
// (src/maturity/desktop-cell-layout.ts) and the REAL rail rules (src/maturity/desktop-menu-tree.ts · desktop-browser-rail.ts).
// Done-when: the menu policy lists a «Browser» rail action (globe · ⌘⇧B = the Browser menu's toggle key) shown to a normal user,
//            and it never takes over a screen route (/chat is still the Chat screen).
// Done-when: a rail click on another screen leaves a one-shot request the cells page takes once.
// Done-when: rail click with the browser closed → a browser cell in focus, the SAME page view on the cell's box.
// Done-when: rail click while popped out → docks back into the main area: same view, same partition, sign-in kept, focus.
// Done-when: rail click with the browser already a cell → focus only, no line to main.
// Done-when: ⌘⇧B (Show or Hide Browser) still closes and reopens the browser cell.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { RightPanel, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { BROWSER_SHORTCUTS } from '../../../../apps/desktop/src/browser-keymap.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { BROWSER_CELL_ID, FILES_CELL_ID, cellLayout, defaultCellState, focusCell, openCell, parseDesktopCellLayout, parseNativeCellsState, reconcileNativeCells, type CellState } from '../../../maturity/desktop-cell-layout.js';
import { desktopRailActions, desktopRailScreen, desktopRailShown, parseDesktopMenuTree } from '../../../maturity/desktop-menu-tree.js';
import { railBrowserRequest, requestRailBrowser, settleRailBrowser, takeRailBrowserRequest } from '../../../maturity/desktop-browser-rail.js';
import type { SimWorldScenario } from '../types.js';
import { FakeView as RealPaneView, jars, rig as browserRig } from './fake-desktop-browser.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
/** The page's chat cell id (apps/pwa/src/lib/cell-layout.ts CHAT_CELL_ID). */
const CHAT_CELL_ID = 'chat-main';
const NATIVE_RE = /detail: (\{.*\}) \}\)\)$/;
/** Electron accelerator → the glyphs a Mac person reads (the rail shows display text). */
const glyphs = (accelerator: string): string => accelerator.split('+').map((k) => ({ CmdOrCtrl: '⌘', Shift: '⇧', Alt: '⌥' } as Record<string, string>)[k] ?? k).join('');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-RAIL',
  title: 'The left rail «Browser» shows the one built-in browser as a main-area cell — opens, docks back from its window, keeps the sign-in',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    jars.clear();

    // 1 · the policy: a Browser rail action for everyone, ⌘⇧B = the Browser menu's toggle, /chat stays the Chat screen.
    const tree = parseDesktopMenuTree(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-menu-tree.yaml'), 'utf8')));
    const actions = desktopRailActions(tree, { advanced: false, enterprise: false });
    check('rail: Browser action shown to a normal user', actions.map((a) => ({ id: a.id, label: a.label, action: a.action, icon: a.icon, shortcut: a.shortcut, route: a.route })),
      [{ id: 'browser', label: 'Browser', action: 'open-browser', icon: 'globe', shortcut: '⌘⇧B', route: '/chat' }]);
    const toggle = BROWSER_SHORTCUTS.find((s) => s.id === 'toggle')!;
    check('rail shortcut = the Browser menu toggle key', { accelerator: toggle.accelerator, shown: glyphs(toggle.accelerator) }, { accelerator: 'CmdOrCtrl+Shift+B', shown: actions[0]?.shortcut });
    check('the action never takes over a screen route', { chat: desktopRailScreen(tree, '/chat')?.label, chatShown: desktopRailShown(tree, '/chat', { advanced: false }) }, { chat: 'Chat', chatShown: true });

    // 2 · a click on another screen: a one-shot request (this window's session storage) the cells page takes once.
    {
      const mem = new Map<string, string>();
      const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
      const before = takeRailBrowserRequest(store);
      requestRailBrowser(store);
      check('rail request: none · taken once · gone', [before, takeRailBrowserRequest(store), takeRailBrowserRequest(store)], [false, true, false]);
    }

    // The desktop window: REAL BrowserPane (rig) under the REAL RightPanel; the page = the REAL cell rules + the rail rules.
    const layoutPolicy = parseDesktopCellLayout(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')));
    const browserPolicy = desktopBrowserPolicy();
    const home = join(ctx.universeRoot, 'home-rail');
    mkdirSync(join(home, 'ud'), { recursive: true });
    const b = browserRig(home);
    const size: [number, number] = [1440, 900];
    const win: RightPanelWindow = { get contentView() { return b.mainRoot as unknown as RightPanelWindow['contentView']; }, getContentSize: () => size, on: () => undefined, isDestroyed: () => false };
    const electron = { WebContentsView: class extends RealPaneView { constructor(o: { webPreferences: Record<string, unknown> }) { super(o); b.views.push(this); } }, shell: { showItemInFolder: () => undefined, openPath: async () => '' } } as unknown as RightPanelElectron;
    const scripts: string[] = [];
    const lines: string[] = [];
    const panel = new RightPanel({
      electron, window: win, appView: { setBounds: () => undefined }, appPage: { executeJavaScript: async (code: string) => { scripts.push(code); return undefined; } },
      browser: b.pane, stateDir: join(home, 'ud'), log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'),
    });
    panel.setProject({ key: 'p1', name: 'p1', folder: null });
    let cells: CellState = openCell(defaultCellState(layoutPolicy, (k) => (k === 'chat' ? CHAT_CELL_ID : k)), { id: 't1', kind: 'terminal', terminalId: 'split-1', launcher: 'claude' }, layoutPolicy);
    let awaiting = false;
    const send = (line: string): void => { lines.push(line); panel.appConsole(`elanous-cells ${line}`); };
    const box = (): { x: number; y: number; width: number; height: number } | null => {
      const slot = cellLayout(layoutPolicy, cells, size[0], size[1], { sidebar: false, windowWidth: size[0] }).slots.find((s) => s.id === BROWSER_CELL_ID);
      return slot ? { x: slot.x, y: slot.y, width: slot.w, height: slot.h } : null;
    };
    /** The page folds main's last word into its cells (and the rail's pending focus), then tells main where the views go. */
    const pageSync = (): void => {
      const last = [...scripts].reverse().find((code) => code.includes('elanous:cells-native'));
      const native = last ? parseNativeCellsState(JSON.parse(NATIVE_RE.exec(last)![1]!)) : null;
      if (native) {
        const settled = settleRailBrowser(reconcileNativeCells(cells, native, layoutPolicy, CHAT_CELL_ID), awaiting);
        cells = settled.state;
        awaiting = settled.awaitingFocus;
      }
      send(`rects ${JSON.stringify({ browser: box(), files: null })}`);
      // Main moved the view: one more pass so the page's rects match main's newest answer.
      const again = [...scripts].reverse().find((code) => code.includes('elanous:cells-native'));
      if (again !== last) pageSync();
    };
    /** The person clicks «Browser» in the rail (on the cells page). */
    const railClick = (): string | null => {
      const step = railBrowserRequest(cells);
      cells = step.state;
      awaiting = step.awaitingFocus;
      if (step.line) send(step.line);
      pageSync();
      return step.line;
    };

    send('hello');
    pageSync();
    // The person signs in to a site in the browser, then closes it.
    b.pane.openForPerson('https://mail.example/');
    const page = b.views.find((v) => v.webContents.url === 'https://mail.example/')!;
    page.webContents.session.cookies.set('mail.example:SID', 'signed-in');
    pageSync();
    send('close browser');
    pageSync();
    check('setup: the browser is closed, no browser cell', { open: b.pane.isOpen(), cell: cells.cells.some((c) => c.id === BROWSER_CELL_ID), onScreen: page.parent !== null }, { open: false, cell: false, onScreen: false });

    // 3 · rail click with the browser closed → a browser cell in focus, the same page on the cell's box.
    const line3 = railClick();
    check('closed → rail: «open browser» · a browser cell in focus · same page view on the cell box', {
      line: line3, focus: cells.focus, open: b.pane.isOpen(), samePage: b.views.filter((v) => v.webContents.url === 'https://mail.example/').length, inMain: page.parent === b.mainRoot, bounds: page.bounds !== null && page.bounds.x === box()?.x && page.bounds.width === box()?.width,
    }, { line: 'open browser', focus: BROWSER_CELL_ID, open: true, samePage: 1, inMain: true, bounds: true });

    // 4 · popped out (⇧⌘O from the cell header) → the rail docks it back into the main area: same view, same sign-in.
    send('popout');
    pageSync();
    const w = b.windows[0];
    check('pop-out: the page is in its own window, the cell steps out of the layout', {
      poppedOut: b.pane.isPoppedOut(), inWindow: !!w && page.parent === w.contentView, cellOut: cells.cells.find((c) => c.id === BROWSER_CELL_ID)?.poppedOut === true, slot: box(),
    }, { poppedOut: true, inWindow: true, cellOut: true, slot: null });
    cells = focusCell(cells, 't1');
    const line4 = railClick();
    check('popped out → rail: docks back into the main area (same view · partition · sign-in) and takes the focus', {
      line: line4, poppedOut: b.pane.isPoppedOut(), windowClosed: w?.isDestroyed() ?? null, inMain: page.parent === b.mainRoot, destroyed: page.webContents.isDestroyed(),
      url: page.webContents.url, partition: page.webContents.session.partition, cookie: page.webContents.session.cookies.get('mail.example:SID'),
      focus: cells.focus, cellIn: cells.cells.find((c) => c.id === BROWSER_CELL_ID)?.poppedOut ?? false, onBox: page.bounds !== null && page.bounds.x === box()?.x && page.bounds.width === box()?.width,
    }, {
      line: 'open browser', poppedOut: false, windowClosed: true, inMain: true, destroyed: false,
      url: 'https://mail.example/', partition: browserPolicy.pane.partition, cookie: 'signed-in',
      focus: BROWSER_CELL_ID, cellIn: false, onBox: true,
    });

    // 5 · already a cell (the person is in the terminal) → the rail only moves the focus; nothing goes to main.
    cells = focusCell(cells, 't1');
    pageSync();
    const sentBefore = lines.filter((l) => !l.startsWith('rects')).length;
    const line5 = railClick();
    check('already a cell → focus only (no new browser, no line to main)', {
      line: line5, focus: cells.focus, sent: lines.filter((l) => !l.startsWith('rects')).length - sentBefore, browserCells: cells.cells.filter((c) => c.kind === 'browser').length,
    }, { line: null, focus: BROWSER_CELL_ID, sent: 0, browserCells: 1 });

    // 6 · ⌘⇧B (Browser › Show or Hide Browser → main: command toggle) still closes and reopens the browser cell.
    panel.command({ cmd: 'toggle', pane: 'browser' });
    pageSync();
    const closed = { open: b.pane.isOpen(), cell: cells.cells.some((c) => c.id === BROWSER_CELL_ID) };
    panel.command({ cmd: 'toggle', pane: 'browser' });
    pageSync();
    check('⌘⇧B still toggles the browser cell', { closed, reopened: { open: b.pane.isOpen(), focus: cells.focus, url: page.webContents.url, files: cells.cells.some((c) => c.id === FILES_CELL_ID) } },
      { closed: { open: false, cell: false }, reopened: { open: true, focus: BROWSER_CELL_ID, url: 'https://mail.example/', files: false } });

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
