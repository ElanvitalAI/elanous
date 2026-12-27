// DESKTOP-BROWSER-RAIL — the real UI path: the real SidebarNav rail «Browser» button and the real CellShell on the chat page,
// in one window. Only the outer boundary is stood in for: the daemon client, the desktop main on the other end of the cells
// wire (its console lines go out, its `elanous:cells-native` report comes back) and the element size jsdom cannot measure.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { SidebarNav } from '@/components/shell/SidebarNav';
import { cellLayoutPolicy, defaultCellState, openCell, saveCellState } from '@/lib/cell-layout';
import { FOCUS_CELL_EVENT } from '@/lib/desktop-space';
import { CellShell } from './CellShell';

const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  CustomEvent: globalThis.CustomEvent, navigator: globalThis.navigator, ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
let lines: string[] = [];
let infoSpy: ReturnType<typeof spyOn> | null = null;
const pushes: string[] = [];
const mapStorage = () => {
  const memory = new Map<string, string>();
  return { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); }, clear: () => memory.clear() };
};

beforeEach(async () => {
  lines = [];
  pushes.length = 0;
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(window, { localStorage: mapStorage(), sessionStorage: mapStorage(), innerWidth: 1440, location: { search: '', origin: 'https://app.elanous.local', pathname: '/app/chat/' } });
  // jsdom lays nothing out: give the cell area the size a desktop window has.
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  class NoResize { observe() {} disconnect() {} }
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, ResizeObserver: NoResize,
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh) @elanous/desktop/0.4.7 Chrome/138.0.7204.97 Electron/37.2.0', platform: 'MacIntel' } });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // The cells wire: CellShell's console lines to the desktop main.
  infoSpy = spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    const text = String(args[0] ?? '');
    if (text.startsWith('elanous-cells ')) lines.push(text.slice('elanous-cells '.length));
  });
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  infoSpy?.mockRestore();
  infoSpy = null;
  Object.assign(globalThis, originals);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act;
});

async function mountChatPage(keptCells = false): Promise<void> {
  // The person already has one terminal cell (the cells are kept per project in local storage).
  const policy = cellLayoutPolicy();
  if (!keptCells) saveCellState(window.localStorage, policy, null, openCell(defaultCellState(policy, () => 'chat-main'), { id: 'term-cell', kind: 'terminal', terminalId: 'rail-term', launcher: 'shell' }, policy));
  const client = { fetchJson: async () => ({}) } as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: 'conversation-1', setSessionId: () => {} };
  const router = { push: (href: string) => { pushes.push(href); }, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;
  await act(async () => root.render(
    createElement(PathnameContext.Provider, { value: '/chat/' },
      createElement(AppRouterContext.Provider, { value: router },
        createElement(DaemonContext.Provider, { value: daemon },
          createElement('nav', null, createElement(SidebarNav)),
          createElement('main', null,
            createElement(CellShell, { desktopSpaces: true, navigation: (mode) => createElement('span', null, mode), Terminal: () => null, children: createElement('p', null, 'chat') })))))));
}

const mode = () => host.querySelector('[data-desktop-space]')?.getAttribute('data-desktop-space');
const browserCell = () => host.querySelector('[data-cell-kind="browser"]');
const focusedCell = () => host.querySelector('[data-cell-focused="true"]')?.getAttribute('data-cell');
const railBrowser = () => host.querySelector<HTMLButtonElement>('[data-elanous-rail-action="browser"]');
/** The desktop main answers over the cells wire (apps/desktop/src/cell-host.ts): the browser view is open and docked. */
const mainReportsBrowserOpen = () => window.dispatchEvent(new CustomEvent('elanous:cells-native', { detail: { browser: { open: true, poppedOut: false, driving: false, title: 'Example' }, files: { open: false } } }));

const full = () => host.querySelector('[data-desktop-space]')?.getAttribute('data-desktop-full') ?? null;
const back = () => host.querySelector<HTMLButtonElement>('[data-el="desktop.browser-full.back"]');
const conversationHidden = () => host.querySelector('section[aria-label="Conversation"]')?.hasAttribute('hidden');
const cellRole = (id: string) => host.querySelector(`[data-cell="${id}"]`)?.getAttribute('data-cell-role');
const lastRects = () => { const r = [...lines].reverse().find((l) => l.startsWith('rects ')); return r ? JSON.parse(r.slice('rects '.length)) as { browser: unknown; files: unknown } : null; };
const mainReports = (browser: { open: boolean; poppedOut?: boolean; title?: string }) => window.dispatchEvent(new CustomEvent('elanous:cells-native', {
  detail: { browser: { open: browser.open, poppedOut: browser.poppedOut ?? false, driving: false, title: browser.title ?? '' }, files: { open: false } } }));

// DESKTOP-BROWSER-FULL (polish goal · Figma 13:45 · 11:75) — the rail's 🌐 fills the window with the browser alone, over the mode.
test('rail «Browser» in Chat mode: the browser alone fills the window (one «open browser» line), Back returns to Chat with the cells as they were', async () => {
  await mountChatPage();
  expect(mode()).toBe('chat');
  expect(full()).toBeNull();
  expect(railBrowser()).not.toBeNull();

  await act(async () => { railBrowser()!.click(); });
  expect(pushes).toEqual([]); // already on the cells page: no navigation
  expect(mode()).toBe('chat'); // the mode underneath is kept
  expect(full()).toBe('browser');
  expect(conversationHidden()).toBe(true);
  expect(host.querySelector('[data-desktop-list]')).toBeNull(); // no side list while full
  expect(lines.filter((line) => line === 'hello' || line === 'open browser')).toEqual(['hello', 'open browser']);
  expect(window.sessionStorage.getItem('elanous.cells.rail-browser')).toBeNull(); // the one-shot request is taken

  // Main answers: the browser is open — it is the only placed cell, the terminal stays mounted but has no slot.
  await act(async () => { mainReports({ open: true, title: 'Example' }); });
  expect(cellRole('browser-main')).toBe('focus');
  expect(cellRole('term-cell')).toBe('absent');
  expect(host.querySelector('[data-el="desktop.browser-full.title"]')?.textContent).toBe('Example');
  expect(host.querySelector('[data-cell="browser-main"] [data-cell-native="browser"]')?.getAttribute('data-cell-native-placed')).toBe('true');
  expect(lines.filter((line) => line === 'open browser')).toEqual(['open browser']);

  // Back: Chat mode as before, the browser view steps away (rects none) but stays open (its tabs are kept by main).
  await act(async () => { back()!.click(); });
  expect(full()).toBeNull();
  expect(mode()).toBe('chat');
  expect(conversationHidden()).toBe(false);
  expect(lastRects()).toEqual({ browser: null, files: null });
  expect(lines.filter((line) => line.startsWith('close') || line === 'popout')).toEqual([]);
});

test('rail «Browser» in Terminal mode: full view, then the rail-free Back returns to Terminal with the same focus; a second rail click reopens nothing', async () => {
  await mountChatPage();
  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'rail-term' } })); });
  expect(mode()).toBe('terminal');
  expect(focusedCell()).toBe('term-cell');

  await act(async () => { railBrowser()!.click(); });
  await act(async () => { mainReports({ open: true, title: 'Example' }); });
  expect(full()).toBe('browser');
  expect(focusedCell()).toBe('browser-main');
  expect(back()?.textContent).toContain('Terminal');

  await act(async () => { back()!.click(); });
  expect(full()).toBeNull();
  expect(mode()).toBe('terminal');
  expect(focusedCell()).toBe('term-cell'); // the layout came back as it was (focus kept)
  expect(browserCell()).not.toBeNull(); // the same browser, now a cell of the strip (tabs kept)

  // Again: the browser is already a docked cell → full view with no new «open browser» line.
  const opens = lines.filter((line) => line === 'open browser').length;
  await act(async () => { railBrowser()!.click(); });
  expect(full()).toBe('browser');
  expect(lines.filter((line) => line === 'open browser').length).toBe(opens);
  // The mode selector (Ctrl+` · the rail's Chat/Terminal) also ends the full view.
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
  expect(full()).toBeNull();
  expect(focusedCell()).toBe('term-cell');

  // Re-entered with the browser docked, main sends no new «open» report: closing still ends it …
  await act(async () => { railBrowser()!.click(); });
  expect(full()).toBe('browser');
  await act(async () => { mainReports({ open: false }); });
  expect(full()).toBeNull();
  expect(mode()).toBe('terminal');
  expect(focusedCell()).toBe('term-cell');
  // … and so does popping out (browser docked again first).
  await act(async () => { mainReports({ open: true, title: 'Example' }); });
  await act(async () => { railBrowser()!.click(); });
  expect(full()).toBe('browser');
  await act(async () => { mainReports({ open: true, poppedOut: true, title: 'Example' }); });
  expect(full()).toBeNull();
  expect(mode()).toBe('terminal');
});

test('leaving for another page takes the browser off the screen (its page stays open), and coming back shows the same page', async () => {
  Object.defineProperty(window.HTMLElement.prototype, 'getBoundingClientRect', { configurable: true, value: () => ({ left: 50, top: 90, width: 1000, height: 700 }) });
  // The desktop main keeps the browser and its page between two visits; only «close browser» ends it.
  const main = { open: false, title: '' };
  const answer = async () => { await act(async () => {
    if (lines.includes('close browser')) main.open = false;
    if (lines.includes('open browser')) Object.assign(main, { open: true, title: main.title || 'Example' });
    if (lines.includes('hello')) mainReports(main);
  }); };
  const placed = { browser: { x: 50, y: 90, width: 1000, height: 700 }, files: null };
  await mountChatPage();
  await act(async () => { railBrowser()!.click(); });
  await answer();
  expect(lastRects()).toEqual(placed);
  lines = [];
  await act(async () => { root.unmount(); });
  expect(lines).toEqual(['rects {"browser":null,"files":null}']);

  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
  lines = [];
  await mountChatPage(true);
  await act(async () => { railBrowser()!.click(); });
  await answer();
  expect([main, full(), lastRects()]).toEqual([{ open: true, title: 'Example' }, 'browser', placed]);
  expect(host.querySelector('[data-el="desktop.browser-full.title"]')?.textContent).toBe('Example');
});

test('the first press after a restart opens the browser, though the kept cells still name the old one', async () => {
  await mountChatPage();
  await act(async () => { railBrowser()!.click(); });
  await act(async () => { mainReports({ open: true, title: 'Example' }); });
  await act(async () => { root.unmount(); }); // the app ends with the browser among the kept cells
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
  lines = [];
  await mountChatPage(true);
  expect(lines).toEqual([]);
  await act(async () => { railBrowser()!.click(); });
  expect(lines).toContain('open browser');
  await act(async () => { mainReports({ open: false }); }); // main's answer to «hello»: there is none yet
  expect(full()).toBe('browser');
  await act(async () => { mainReports({ open: true }); });
  expect([full(), cellRole('browser-main')]).toEqual(['browser', 'focus']);
});

test('edges: an empty browser fills the window as «New tab»; main\'s first «closed» answer does not end it; closing (⌘⇧B / ✕) or popping out after it showed returns to the mode', async () => {
  await mountChatPage();
  await act(async () => { railBrowser()!.click(); });
  // Main's answer to the hello can still say «closed» while it opens the browser: stay full, show the empty tab.
  await act(async () => { mainReports({ open: false }); });
  expect(full()).toBe('browser');
  expect(host.querySelector('[data-cell="browser-main"] [data-cell-native="browser"]')?.textContent).toBe('New tab');
  expect(host.querySelector('[data-el="desktop.browser-full.title"]')?.textContent).toBe('New tab');
  await act(async () => { mainReports({ open: true }); });
  expect(full()).toBe('browser');
  // ⌘⇧B closes the browser: nothing to fill the window with → back to Chat.
  await act(async () => { mainReports({ open: false }); });
  expect(full()).toBeNull();
  expect(mode()).toBe('chat');

  // Pop-out (⇧⌘O) after it showed: back to the mode as well.
  await act(async () => { railBrowser()!.click(); });
  await act(async () => { mainReports({ open: true, title: 'Example' }); });
  expect(full()).toBe('browser');
  await act(async () => { mainReports({ open: true, poppedOut: true, title: 'Example' }); });
  expect(full()).toBeNull();
  expect(mode()).toBe('chat');
});

test('edge: Back before the browser arrives — its late «open» answer joins the strip and never takes the focus of the mode returned to', async () => {
  await mountChatPage();
  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'rail-term' } })); });
  expect(focusedCell()).toBe('term-cell');
  await act(async () => { railBrowser()!.click(); });
  expect(full()).toBe('browser');
  await act(async () => { back()!.click(); });
  expect(full()).toBeNull();
  expect(mode()).toBe('terminal');
  // Main's answer to this request arrives late (a main that answers by id · an older main keeps no focus · r7).
  const id = lines.filter((line) => line.startsWith('request ')).at(-1)!.slice('request '.length);
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:cells-native', { detail: { browser: { open: true, poppedOut: false, driving: false, title: 'Example', answered: id }, files: { open: false } } })); });
  expect(full()).toBeNull();
  expect(focusedCell()).toBe('term-cell');
  expect(browserCell()).not.toBeNull();
  expect(cellRole('browser-main')).toMatch(/^strip-/);
  // After that one answer the browser behaves as before: the cells' own Browser opening rules are unchanged.
  await act(async () => { mainReports({ open: false }); });
  expect(browserCell()).toBeNull();
});

test('edge: rail → Back → main says closed → the cells\' own Browser button opens it: the normal focus rule is back (the browser takes the focus)', async () => {
  await mountChatPage();
  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'rail-term' } })); });
  await act(async () => { railBrowser()!.click(); });
  await act(async () => { back()!.click(); });
  await act(async () => { mainReports({ open: false }); });
  expect(focusedCell()).toBe('term-cell');
  const button = host.querySelector<HTMLButtonElement>('button[aria-label="Open the browser"]');
  expect(button).not.toBeNull();
  await act(async () => { button!.click(); });
  await act(async () => { mainReports({ open: true, title: 'Example' }); });
  expect(full()).toBeNull();
  expect(focusedCell()).toBe('browser-main');
});

test('edge (older main · no request ids · Terra #44174 r7): no focus is kept for the request — a later open follows the normal focus rule', async () => {
  await mountChatPage();
  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'rail-term' } })); });
  await act(async () => { railBrowser()!.click(); });
  await act(async () => { back()!.click(); });
  await act(async () => { mainReports({ open: false }); });
  await act(async () => { mainReports({ open: true, title: 'Example' }); });
  expect(focusedCell()).toBe('browser-main');
});

// Terra #44174 r5 — a main that numbers requests: the full view's request ends only with main's answer to IT.
const mainReportsNumbered = (open: boolean, answered: string) => window.dispatchEvent(new CustomEvent('elanous:cells-native', {
  detail: { browser: { open, poppedOut: false, driving: false, title: open ? 'Example' : '', answered }, files: { open: false } } }));

test('edge (numbered main): rail → Back → two «closed» reports before the late «open» answer — the answer never takes the terminal focus', async () => {
  await mountChatPage();
  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'rail-term' } })); });
  expect(focusedCell()).toBe('term-cell');
  await act(async () => { railBrowser()!.click(); });
  // The request is numbered before «open browser».
  const sent = lines.filter((line) => line.startsWith('request ') || line === 'open browser');
  expect(sent).toHaveLength(2);
  expect(sent[0]).toMatch(/^request [A-Za-z0-9-]+$/);
  expect(sent[1]).toBe('open browser');
  const id = sent[0]!.slice('request '.length);
  await act(async () => { back()!.click(); });
  await act(async () => { mainReportsNumbered(false, ''); });
  await act(async () => { mainReportsNumbered(false, ''); });
  await act(async () => { mainReportsNumbered(true, id); });
  expect(full()).toBeNull();
  expect(focusedCell()).toBe('term-cell');
  expect(cellRole('browser-main')).toMatch(/^strip-/);
});

test('edge (numbered main): rail → Back → closed twice → a browser the person opens (⌘⇧B · not this request) follows the normal focus rule', async () => {
  await mountChatPage();
  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'rail-term' } })); });
  await act(async () => { railBrowser()!.click(); });
  await act(async () => { back()!.click(); });
  await act(async () => { mainReportsNumbered(false, ''); });
  await act(async () => { mainReportsNumbered(false, ''); });
  await act(async () => { mainReportsNumbered(true, ''); });
  expect(focusedCell()).toBe('browser-main');
});

test('edge (Terra #44174 r6 ② · #44220): a new page never takes the previous page\'s answer for its own request', async () => {
  await mountChatPage();
  await act(async () => { railBrowser()!.click(); });
  const first = lines.filter((line) => line.startsWith('request ')).at(-1)!.slice('request '.length);
  // The page goes away (route change · reload) with main's answer to its request on record.
  await act(async () => { root.unmount(); });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
  lines = [];
  await mountChatPage();
  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'rail-term' } })); });
  await act(async () => { railBrowser()!.click(); });
  const second = lines.filter((line) => line.startsWith('request ')).at(-1)!.slice('request '.length);
  expect(second).not.toBe(first);
  await act(async () => { back()!.click(); });
  // A report still carrying the old page's answer is not this request's answer: the request stays (the next answer is kept).
  await act(async () => { mainReportsNumbered(false, first); });
  await act(async () => { mainReportsNumbered(true, second); });
  expect(focusedCell()).toBe('term-cell');
});

test('edge (Terra #44174 r8): a second rail request before the first answer gets its own id; both late answers keep the terminal focus', async () => {
  await mountChatPage();
  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'rail-term' } })); });
  await act(async () => { railBrowser()!.click(); });
  await act(async () => { back()!.click(); });
  await act(async () => { railBrowser()!.click(); });
  await act(async () => { back()!.click(); });
  const ids = lines.filter((line) => line.startsWith('request ')).map((line) => line.slice('request '.length));
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toBe(ids[1]);
  await act(async () => { mainReportsNumbered(true, ids[0]!); });
  expect(focusedCell()).toBe('term-cell');
  await act(async () => { mainReportsNumbered(false, ''); });
  await act(async () => { mainReportsNumbered(true, ids[1]!); });
  expect(focusedCell()).toBe('term-cell');
});
