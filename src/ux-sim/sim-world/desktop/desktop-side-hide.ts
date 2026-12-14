// DESKTOP-SIDE-HIDE (polish goal · 대표 12-08) — sim scene over the REAL CellShell (desktop modes, the shipped
// graphs/policies/desktop-layout.yaml), the REAL RightPanel (Electron main, shipped panels policy) and the REAL BrowserPane
// (fake Electron views that really attach / detach). Synthetic events only: the person's clicks on the side toggles, the
// desktop menu's side event, the page's console lines.
// Done-when: Chat and Terminal each hide and restore the left side and the right side on their own (each mode remembers its own).
// Done-when: both sides hidden = the centre takes the whole width (Terminal: the cells' column 100% · Chat: the app view the window).
// Done-when: hiding / restoring never remounts a running terminal cell or the conversation, and never closes the browser
//            (same view objects, same tabs, no reload, sign-in kept — it only leaves the screen and comes back).
// Done-when: something opened in the side panel while it is hidden asks the page to show its right side (never off screen).
// Done-when: 2560 · 1440 · 1024 windows: the hidden side panel gives the app view the whole window.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { RightPanel, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { REQUEST_TERMINALS_EVENT } from '../../../../apps/pwa/src/lib/desktop-space.js';
import { DESKTOP_SIDE_EVENT } from '../../../../apps/pwa/src/lib/desktop-sides.js';
import type { SimWorldScenario } from '../types.js';
import { FakeView as RealPaneView, jars, rig as browserRig } from './fake-desktop-browser.js';
import { renderPwa } from './overview-render.js';

type Box = { x: number; y: number; width: number; height: number };
/** The page's right-bottom box the stubbed layout reports (Terminal mode's dock for the side panel). */
const DOCK = { x: 1210, y: 520, width: 518, height: 560 };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SIDE-HIDE',
  title: 'Chat and Terminal each hide and restore their left and right sides on their own — the centre takes the width, no PTY or browser closes',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };

    // ── Part A · the page (real CellShell) ──
    const wire: string[] = [];
    const realInfo = console.info;
    console.info = (...args: unknown[]) => { wire.push(args.map(String).join(' ')); };
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({}), {
      desktopSpaces: true, children: 'Conversation content', navigation: (mode: string) => `list-${mode}`,
    }, { sessionId: 'conv-1', url: 'http://device/app/chat/?project=demo' });
    try {
      // Every element reports the same box (JSDOM has no layout): the right-bottom dock measures to DOCK.
      page.window.HTMLElement.prototype.getBoundingClientRect = function () {
        return { ...DOCK, top: DOCK.y, left: DOCK.x, right: DOCK.x + DOCK.width, bottom: DOCK.y + DOCK.height, toJSON: () => DOCK } as DOMRect;
      };
      const doc = page.doc;
      const button = (label: string) => [...doc.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent === label) ?? null;
      const click = async (el: Element | null): Promise<void> => { await page.act(() => { (el as HTMLElement | null)?.click(); }); };
      const toggle = (side: 'left' | 'right') => doc.querySelector(`[data-el="desktop.side.${side}.toggle"]`);
      const panelLines = () => wire.filter((l) => l.startsWith('[desktop-mode-panel]'));
      const lastPanel = () => panelLines().at(-1) ?? null;
      const gridOf = () => {
        const grid = doc.querySelector('[aria-label="Conversation"]')?.parentElement as HTMLElement | null;
        return grid ? `${grid.style.gridTemplateColumns} | ${grid.style.gridTemplateRows}` : null;
      };
      const read = () => {
        const aside = doc.querySelector('[data-el="side.left"]');
        const conv = doc.querySelector('[aria-label="Conversation"]') as HTMLElement | null;
        return {
          mode: doc.querySelector('[data-desktop-space]')?.getAttribute('data-desktop-space'),
          left: aside?.getAttribute('data-side-shown') === 'true' && /\bmd:block\b/.test(aside.className),
          leftMounted: aside?.textContent ?? null,
          grid: gridOf(),
          conversationHidden: conv?.hidden ?? null,
          leftButton: toggle('left')?.getAttribute('aria-label') ?? null,
          rightButton: toggle('right')?.getAttribute('aria-label') ?? null,
        };
      };

      // Terminal mode with one running terminal cell.
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent(REQUEST_TERMINALS_EVENT, { detail: { count: 1 } })); });
      await page.settle();
      const term = doc.querySelector('[data-cell-kind="terminal"]');
      const conv = doc.querySelector('[aria-label="Conversation"]');
      check('terminal · start: both sides shown · cells | right column · the dock line', { ...read(), terminal: term !== null, panel: lastPanel() }, {
        mode: 'terminal', left: true, leftMounted: 'list-terminal', grid: '64% 36% | 45% 55%', conversationHidden: false,
        leftButton: 'Hide the left side', rightButton: 'Hide the right side', terminal: true, panel: `[desktop-mode-panel] ${DOCK.x},${DOCK.y},${DOCK.width},${DOCK.height}`,
      });
      await click(toggle('left'));
      check('terminal · left hidden alone: the list leaves (still mounted) · right column kept', { ...read(), panel: lastPanel() }, {
        mode: 'terminal', left: false, leftMounted: 'list-terminal', grid: '64% 36% | 45% 55%', conversationHidden: false,
        leftButton: 'Show the left side', rightButton: 'Hide the right side', panel: `[desktop-mode-panel] ${DOCK.x},${DOCK.y},${DOCK.width},${DOCK.height}`,
      });
      await click(toggle('right'));
      check('terminal · both hidden: the cells take the whole width · side panel off screen', { ...read(), panel: lastPanel() }, {
        mode: 'terminal', left: false, leftMounted: 'list-terminal', grid: '100% 0% | 100% 0%', conversationHidden: true,
        leftButton: 'Show the left side', rightButton: 'Show the right side', panel: '[desktop-mode-panel] hidden',
      });
      await click(toggle('left'));
      check('terminal · right hidden alone: the list back · centre still without the right column', { ...read(), panel: lastPanel() }, {
        mode: 'terminal', left: true, leftMounted: 'list-terminal', grid: '100% 0% | 100% 0%', conversationHidden: true,
        leftButton: 'Hide the left side', rightButton: 'Show the right side', panel: '[desktop-mode-panel] hidden',
      });

      // Chat mode keeps its own sides (both shown) while Terminal's right stays hidden.
      await click(button('Chat'));
      check('chat · its own sides: both shown · the side panel back to its own place', { ...read(), panel: lastPanel() }, {
        mode: 'chat', left: true, leftMounted: 'list-chat', grid: '0% 100% | 100% 0%', conversationHidden: false,
        leftButton: 'Hide the left side', rightButton: 'Hide the right side', panel: '[desktop-mode-panel] reset',
      });
      await click(toggle('right'));
      const chatRightHidden = { ...read(), panel: lastPanel() };
      await click(toggle('left'));
      check('chat · right hidden, then both: the conversation keeps the centre · side panel off screen', { chatRightHidden, both: { ...read(), panel: lastPanel() } }, {
        chatRightHidden: { mode: 'chat', left: true, leftMounted: 'list-chat', grid: '0% 100% | 100% 0%', conversationHidden: false, leftButton: 'Hide the left side', rightButton: 'Show the right side', panel: '[desktop-mode-panel] hidden' },
        both: { mode: 'chat', left: false, leftMounted: 'list-chat', grid: '0% 100% | 100% 0%', conversationHidden: false, leftButton: 'Show the left side', rightButton: 'Show the right side', panel: '[desktop-mode-panel] hidden' },
      });
      // The desktop menu's event: { side } flips · { side, shown } sets (a second «shown» changes nothing).
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent(DESKTOP_SIDE_EVENT, { detail: { side: 'left' } })); });
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent(DESKTOP_SIDE_EVENT, { detail: { side: 'right', shown: true } })); });
      await page.act(() => { page.window.dispatchEvent(new page.window.CustomEvent(DESKTOP_SIDE_EVENT, { detail: { side: 'right', shown: true } })); });
      check('chat · menu event: left flipped back · right set shown', { ...read(), panel: lastPanel() }, {
        mode: 'chat', left: true, leftMounted: 'list-chat', grid: '0% 100% | 100% 0%', conversationHidden: false,
        leftButton: 'Hide the left side', rightButton: 'Hide the right side', panel: '[desktop-mode-panel] reset',
      });

      // Back to Terminal: its right side is still hidden (remembered per mode); restore it.
      await click(button('Terminal'));
      const backHidden = { ...read(), panel: lastPanel() };
      await click(toggle('right'));
      const restored = { ...read(), panel: lastPanel() };
      check('terminal · remembered hidden right · restore = the right column and the dock line again', { backHidden, restored }, {
        backHidden: { mode: 'terminal', left: true, leftMounted: 'list-terminal', grid: '100% 0% | 100% 0%', conversationHidden: true, leftButton: 'Hide the left side', rightButton: 'Show the right side', panel: '[desktop-mode-panel] hidden' },
        restored: { mode: 'terminal', left: true, leftMounted: 'list-terminal', grid: '64% 36% | 45% 55%', conversationHidden: false, leftButton: 'Hide the left side', rightButton: 'Hide the right side', panel: `[desktop-mode-panel] ${DOCK.x},${DOCK.y},${DOCK.width},${DOCK.height}` },
      });
      // The terminal cell went through Chat (its own unmount rule) — hide / restore inside Terminal mode keeps the same node.
      const termNow = doc.querySelector('[data-cell-kind="terminal"]');
      const convNow = doc.querySelector('[aria-label="Conversation"]');
      await click(toggle('right'));
      await click(toggle('left'));
      await click(toggle('right'));
      await click(toggle('left'));
      check('no remount: the conversation (whole run) and the running terminal cell (across the Terminal toggles) are the same nodes', {
        conversation: doc.querySelector('[aria-label="Conversation"]') === conv && convNow === conv,
        terminal: term !== null && termNow !== null && doc.querySelector('[data-cell-kind="terminal"]') === termNow,
      }, { conversation: true, terminal: true });
      const stored = (mode: string) => JSON.parse(page.window.localStorage.getItem(`elanous.desktop.sides.v1:${mode}`) ?? 'null');
      check('each mode remembers its own sides (policy key)', { chat: stored('chat'), terminal: stored('terminal') }, { chat: { left: true, right: true }, terminal: { left: true, right: true } });

      // A reload with different sides stored per mode: each mode comes back with its own, and a mode switch sends that mode's
      // line alone (never the other mode's in between).
      page.window.localStorage.setItem('elanous.desktop.sides.v1:chat', JSON.stringify({ left: true, right: false }));
      page.window.localStorage.setItem('elanous.desktop.sides.v1:terminal', JSON.stringify({ left: false, right: true }));
      page.window.localStorage.setItem('elanous.desktop.space.v1:demo', 'chat');
      const remountAt = wire.length;
      await page.update!({ key: 'reloaded', desktopSpaces: true, children: 'Conversation content', navigation: (mode: string) => `list-${mode}` });
      const reloadedChat = { ...read(), sent: wire.slice(remountAt).filter((l) => l.startsWith('[desktop-mode-panel]') && !l.endsWith('reset')) };
      const switchAt = wire.length;
      await click(button('Terminal'));
      const reloadedTerminal = { ...read(), sent: wire.slice(switchAt).filter((l) => l.startsWith('[desktop-mode-panel]')) };
      const backAt = wire.length;
      await click(button('Chat'));
      const backChat = wire.slice(backAt).filter((l) => l.startsWith('[desktop-mode-panel]'));
      check('reload · each mode its own stored sides · a switch sends only that mode\'s line', { reloadedChat, reloadedTerminal, backChat }, {
        reloadedChat: { mode: 'chat', left: true, leftMounted: 'list-chat', grid: '0% 100% | 100% 0%', conversationHidden: false, leftButton: 'Hide the left side', rightButton: 'Show the right side', sent: ['[desktop-mode-panel] hidden'] },
        reloadedTerminal: { mode: 'terminal', left: false, leftMounted: 'list-terminal', grid: '64% 36% | 45% 55%', conversationHidden: false, leftButton: 'Show the left side', rightButton: 'Hide the right side', sent: [`[desktop-mode-panel] ${DOCK.x},${DOCK.y},${DOCK.width},${DOCK.height}`] },
        backChat: ['[desktop-mode-panel] hidden'],
      });
    } finally {
      console.info = realInfo;
      await page.close();
    }

    // ── Part B · the desktop main (real RightPanel + real BrowserPane) ──
    for (const width of [2560, 1440, 1024]) {
      jars.clear();
      const home = join(ctx.universeRoot, `home-side-hide-${width}`);
      mkdirSync(join(home, 'ud'), { recursive: true });
      const b = browserRig(home);
      const size: [number, number] = [width, 900];
      const win: RightPanelWindow = { get contentView() { return b.mainRoot as unknown as RightPanelWindow['contentView']; }, getContentSize: () => size, on: () => undefined, isDestroyed: () => false };
      const electron = { WebContentsView: RealPaneView, shell: { showItemInFolder: () => undefined, openPath: async () => '' } } as unknown as RightPanelElectron;
      const scripts: string[] = [];
      let app: Box = { x: 0, y: 0, width, height: 900 };
      const panel = new RightPanel({
        electron, window: win, appView: { setBounds: (rect) => { app = rect; } }, appPage: { executeJavaScript: async (code: string) => { scripts.push(code); return undefined; } },
        browser: b.pane, stateDir: join(home, 'ud'), log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'),
      });
      panel.setProject({ key: 'p1', name: 'p1', folder: null });
      // Chat mode: the person's browser in the side panel, signed in, two tabs, some history.
      b.pane.openForPerson('https://mail.example/');
      const mail = b.views.find((v) => v.webContents.url === 'https://mail.example/')!;
      mail.webContents.session.cookies.set('mail.example:SID', 'signed-in');
      void mail.webContents.loadURL('https://mail.example/inbox');
      b.pane.newPersonTab('https://docs.example/');
      b.pane.selectPersonTab(0);
      const views = b.views.length;
      const loads = mail.webContents.loads.length;
      const tabs = () => b.views.filter((v) => /^https:/.test(v.webContents.url) && !v.webContents.isDestroyed()).map((v) => v.webContents.url).sort();
      const state = () => ({
        open: b.pane.isOpen(), onScreen: mail.parent === b.mainRoot, beside: mail.parent === b.mainRoot && (mail.bounds?.x ?? -1) >= app.width,
        appWhole: app.width === width, sideHidden: panel.isSideHidden(), views: b.views.length - views, reloads: mail.webContents.loads.length - loads,
        tabs: tabs(), signedIn: mail.webContents.session.cookies.get('mail.example:SID') === 'signed-in',
      });
      const shownSide = { open: true, onScreen: true, beside: true, appWhole: false, sideHidden: false, views: 0, reloads: 0, tabs: ['https://docs.example/', 'https://mail.example/inbox'], signedIn: true };
      const hiddenSide = { ...shownSide, onScreen: false, beside: false, appWhole: true, sideHidden: true };
      const before = state();
      panel.appConsole('[desktop-mode-panel] hidden');
      const hidden = state();
      panel.appConsole('[desktop-mode-panel] reset');
      const back = state();
      check(`${width} · chat: hide → the app takes the window, the browser only leaves the screen · reset → beside again (same view)`, { before, hidden, back }, { before: shownSide, hidden: hiddenSide, back: shownSide });

      // Terminal mode: docked at the page's right-bottom box (the right column's share of this window); hidden; docked again.
      const dock = { x: Math.round(width * 0.64), y: 400, width: width - Math.round(width * 0.64), height: 500 };
      panel.appConsole(`[desktop-mode-panel] ${dock.x},${dock.y},${dock.width},${dock.height}`);
      const inDock = () => (mail.bounds?.x ?? -1) >= dock.x && (mail.bounds?.y ?? -1) >= dock.y && mail.parent === b.mainRoot;
      const docked = inDock();
      panel.appConsole('[desktop-mode-panel] hidden');
      const dockHidden = { onScreen: mail.parent === b.mainRoot, appWhole: app.width === width };
      panel.appConsole(`[desktop-mode-panel] ${dock.x},${dock.y},${dock.width},${dock.height}`);
      check(`${width} · terminal: dock → hidden → dock: the same view back in the dock box, no reload`, { docked, dockHidden, redocked: inDock(), open: b.pane.isOpen(), reloads: mail.webContents.loads.length - loads, views: b.views.length - views }, {
        docked: true, dockHidden: { onScreen: false, appWhole: true }, redocked: true, open: true, reloads: 0, views: 0,
      });

      // Hidden, then Files opened from the menu: the page is asked to show its right side (set, not flip).
      panel.appConsole('[desktop-mode-panel] hidden');
      const asked = scripts.length;
      panel.command({ cmd: 'show', pane: 'files' });
      const reveal = scripts.slice(asked).filter((code) => code.includes('elanous:desktop-side'));
      check(`${width} · opened while hidden → the page shows its right side`, reveal.map((code) => /detail: (\{.*\}) \}\)\)$/.exec(code)?.[1] ?? code), ['{"side":"right","shown":true}']);
      panel.command({ cmd: 'hide', pane: 'files' });
      // The menu's View › Show or Hide the Right Side: a plain flip.
      const menuAt = scripts.length;
      panel.toggleSide('right');
      check(`${width} · menu: View › Show or Hide the Right Side → the page's side event`, scripts.slice(menuAt).map((code) => /detail: (\{.*\}) \}\)\)$/.exec(code)?.[1] ?? code), ['{"side":"right"}']);
    }
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0]! } : { ok: true };
  },
}];
