// DESIGN-BROWSER-SPLIT-TOGGLE — the product path, offline: the real ED2 editor and the real desktop bridge in an app page
// (linkedom) ⇄ the real desktop main pieces — RightPanel (cells wire · placement), BrowserPane (CDP highlight · pick),
// DesignBrowserLink — joined only by what joins them in the app: the page's console lines one way, executeJavaScript the other.
// The stand-ins are the engine: the page in the browser is JSDOM answering CDP, Electron's views are fakes.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { parseHTML } from 'linkedom';
import { createDesignBoard, type DesignBoard } from '../../../../../src/design/design-model';
import { DesignCanvasEditor } from './DesignCanvasEditor';
import { createDesktopBrowserBridge, type DesktopBrowserBridge } from '../../lib/design/desktop-browser-bridge';
import { DesignBrowserLink } from '../../../../desktop/src/design/browser-link';
import { RightPanel, type RightPanelElectron, type RightPanelWindow } from '../../../../desktop/src/right-panel';
import { PageWc, paneRig, seedRect, flush } from '../../../../../src/ux-sim/sim-world/design/design-browser-element-pick';

const keep = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
let dirs: string[] = [];
const cleanup: Array<() => void> = [];
let site: JSDOM | null = null;

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  for (const c of cleanup.splice(0)) c();
  for (const [k, v] of Object.entries({ window: keep.window, document: keep.document, navigator: keep.navigator, HTMLElement: keep.HTMLElement, Node: keep.Node })) {
    if (v === undefined) delete (globalThis as Record<string, unknown>)[k]; else (globalThis as Record<string, unknown>)[k] = v;
  }
  globalThis.Event = keep.Event;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = keep.act;
  site?.window.close(); site = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const PAGE = 'http://localhost:3000/';
const SLOT_RECT = { left: 700, top: 120, width: 520, height: 640 };

function board(): DesignBoard {
  return createDesignBoard({
    id: 'signup-board', projectId: 'p', title: 'Signup', updatedAt: '2026-12-13T00:00:00.000Z',
    themeTokens: { '--accent': '#4579F2', '--surface': '#FFFFFF' },
    frames: [{
      id: 'frame-signup', title: '가입', stepId: null, device: 'web', width: 1440, height: 900,
      layers: [{
        id: 'root', name: '가입 화면', kind: 'container', tokenRefs: { fill: '--surface' },
        children: [
          { id: 'title', name: '제목', kind: 'text', tokenRefs: {}, pickedFrom: { url: PAGE, selector: 'h1' } },
          { id: 'btn', name: '가입 버튼', kind: 'button', dataEl: 'signup.submit', tokenRefs: { fill: '--accent' } },
          { id: 'free', name: '메모', kind: 'text', tokenRefs: {} },
        ],
      }],
    }],
  });
}

interface Rig {
  readonly lines: string[];
  readonly chatScripts: string[];
  readonly panel: RightPanel;
  readonly link: DesignBrowserLink;
  readonly tab: PageWc;
  readonly toolbar: PageWc;
  readonly pane: ReturnType<typeof paneRig>['pane'];
  readonly bridge: DesktopBrowserBridge;
  readonly open: () => boolean;
  readonly reloadPage: () => void;
}

/** Wire the app page (linkedom window · real bridge) to the real main pieces. `browserAlreadyOpen` = the person had the side browser open. */
async function rig(browserAlreadyOpen = false): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'design-split-')); dirs.push(dir);
  const lines: string[] = [];
  const chatScripts: string[] = [];
  site = new JSDOM('<!doctype html><html><body><main><h1>Welcome</h1><button data-el="signup.submit"><span class="label">Sign up</span></button><p class="legal">Terms</p></main></body></html>', { url: PAGE, runScripts: 'outside-only' });
  const doc = site.window.document;
  for (const el of doc.querySelectorAll('h1, button, .label, .legal')) seedRect(el, [10, 10, 100, 30]);

  // main → page: what executeJavaScript(code) does in the app page (the scripts are `window.dispatchEvent(new CustomEvent(…))`).
  const runInPage = (code: string): unknown => {
    if (!code.includes('dispatchEvent')) { chatScripts.push(code); return code.includes('appendToChat') || code.includes('elanous-chat') ? false : true; }
    try { new Function('window', 'CustomEvent', code)(window, (window as unknown as { CustomEvent: unknown }).CustomEvent); return true; } catch { return false; }
  };
  const { pane, views } = paneRig(dir, (code) => { chatScripts.push(code); return runInPage(code); });
  const win = { contentView: { addChildView() {}, removeChildView() {} }, getContentSize: () => [1440, 900], on: () => undefined, isDestroyed: () => false } as unknown as RightPanelWindow;
  const panel = new RightPanel({
    electron: { WebContentsView: class { webContents = { on() { return this; }, async loadFile() {}, async loadURL() {}, async executeJavaScript() {}, setWindowOpenHandler() {}, isDestroyed: () => false }; setBounds() {} setBackgroundColor() {} }, shell: { showItemInFolder() {}, openPath: async () => '' } } as unknown as RightPanelElectron,
    window: win, appView: { setBounds() {} }, appPage: { executeJavaScript: async (code: string) => runInPage(code) },
    browser: pane, stateDir: dir, log: () => undefined, htmlDir: join(dir, 'html'), workUrl: () => null,
  });
  // The pane builds its toolbar and page views on first use; open and close it once so the test can reach them.
  pane.show(false); pane.hide();
  const [toolbar, tab] = [views[0]!, views[1]!] as [PageWc, PageWc];
  tab.url = PAGE;
  tab.dom = doc;
  tab.nodes = new Map<number, Element>([[1, doc.querySelector('h1')!], [2, doc.querySelector('.label')!], [3, doc.querySelector('.legal')!]]);
  if (browserAlreadyOpen) panel.command({ cmd: 'show', pane: 'browser' });

  const link = new DesignBrowserLink({ pane: () => pane, appPage: () => ({ executeJavaScript: async (c: string) => runInPage(c) }) });
  // page → main: the app page's console. Same order as features/browser/index.ts: the Design link first, then the cells wire.
  const consoleToMain = (message: string) => { lines.push(message); if (link.handleConsole(message)) return; panel.appConsole(message); };
  const realInfo = console.info;
  console.info = (m: unknown) => { if (typeof m === 'string' && m.startsWith('elanous-')) consoleToMain(m); else realInfo(m); };
  // linkedom's elements have no layout: the browser column is where the test says it is.
  const proto = (window as unknown as { HTMLElement: { prototype: { getBoundingClientRect: () => unknown } } }).HTMLElement.prototype;
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const r = this.getAttribute('data-el') === 'design.canvas.browser' ? SLOT_RECT : { left: 0, top: 0, width: 0, height: 0 };
    return { ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height };
  };
  const bridge = createDesktopBrowserBridge();
  cleanup.push(() => { bridge.dispose(); console.info = realInfo; });
  return { lines, chatScripts, panel, link, tab, toolbar, pane, bridge, open: () => panel.currentPanels().browser, reloadPage: () => { link.end(); panel.appNavigated(); } };
}

const q = <T extends Element = HTMLElement>(sel: string) => host.querySelector(sel) as T | null;
async function click(sel: string) { await act(async () => { q(sel)!.dispatchEvent(new window.Event('click', { bubbles: true })); }); await act(async () => { await flush(); }); }
async function mount(r: Rig, storage: { getItem(k: string): string | null; setItem(k: string, v: string): void } | null = null) {
  await act(async () => {
    root.render(<DesignCanvasEditor board={board()} frameId="frame-signup" onSave={() => {}} storage={storage} browser={r.bridge} now={() => '2026-12-13T00:00:00.000Z'} />);
  });
}
const mem = () => { const d = new Map<string, string>(); return { d, getItem: (k: string) => d.get(k) ?? null, setItem: (k: string, v: string) => { d.set(k, v); } }; };
/** A person: Pick in the browser toolbar → click node `id` on the page. */
async function pickInBrowser(r: Rig, id: number) {
  r.toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick');
  await act(async () => { await flush(); });
  r.tab.cdpEvent('Overlay.inspectNodeRequested', { backendNodeId: id });
  await act(async () => { await flush(); });
}
const sel = (id: string) => q(`[data-el="design.canvas.layer"][data-layer-id="${id}"]`)!.getAttribute('aria-pressed') === 'true';

test('split view: the native browser is mounted in the editor column and the link comes up', async () => {
  const r = await rig();
  await mount(r);
  expect(r.lines).toEqual([]); // canvas only: nothing is said to the desktop
  expect(q('[data-el="design.canvas.browser"]')).toBeNull();
  await click('[data-el="design.canvas.view.split"]');
  expect(r.lines).toContain('elanous-cells hello');
  expect(r.lines).toContain('elanous-cells open browser');
  expect(r.lines.some((l) => l.startsWith('elanous-design-browser ') && l.includes('"hello"'))).toBe(true);
  expect(r.lines.find((l) => l.startsWith('elanous-cells rects '))).toBe(`elanous-cells rects {"browser":{"x":700,"y":120,"width":520,"height":640},"files":null}`);
  expect(r.open()).toBe(true);
  expect(r.panel.currentBrowserHost()).toBe('cell');
  expect(r.panel.browserRect()).toEqual({ x: 700, y: 120, width: 520, height: 640 });
  expect(r.link.active).toBe(true);
  expect(q('[data-el="design.canvas.browser.status"]')!.textContent).toContain('연결됨');
});

test('canvas → browser: selecting a layer outlines that element on the real page; an unlinked layer clears it and says why', async () => {
  const r = await rig();
  await mount(r);
  await click('[data-el="design.canvas.view.split"]');
  expect(r.tab.highlighted).toBe(site!.window.document.querySelector('h1')); // first layer (picked from main > h1)
  await click('[data-el="design.canvas.layer"][data-layer-id="btn"]');
  expect(r.tab.highlighted).toBe(site!.window.document.querySelector('button[data-el="signup.submit"]'));
  await click('[data-el="design.canvas.layer"][data-layer-id="free"]');
  expect(r.tab.highlighted).toBeNull();
  expect(q('[data-el="design.canvas.link-note"]')!.textContent).toContain('메모');
});

test('browser → canvas: a pick selects its layer (the nearest data-el), not the chat; an unmapped pick keeps the selection and says why', async () => {
  const r = await rig();
  await mount(r);
  await click('[data-el="design.canvas.view.split"]');
  r.chatScripts.length = 0;
  await pickInBrowser(r, 2); // the label span INSIDE the signup button
  expect(sel('btn')).toBe(true);
  expect(r.chatScripts.some((c) => c.includes('Picked element'))).toBe(false); // nothing was typed into the chat input
  await pickInBrowser(r, 1); // h1 → picked-from selector
  expect(sel('title')).toBe(true);
  await pickInBrowser(r, 3); // .legal → no layer
  expect(sel('title')).toBe(true);
  expect(q('[data-el="design.canvas.link-note"]')!.textContent).toContain('No layer is linked');
  // The pick is still the pane's «last pick»: Send to Canvas / Copy Color keep working on it.
  expect(r.pane.menuTemplate().some((row) => row.label?.startsWith('Picked Element'))).toBe(true);
});

test('leaving the browser views gives the browser back: link off, outline cleared, browser closed, picks go to the chat again', async () => {
  const r = await rig();
  await mount(r);
  await click('[data-el="design.canvas.view.split"]');
  await click('[data-el="design.canvas.layer"][data-layer-id="btn"]');
  expect(r.tab.highlighted).not.toBeNull();
  await click('[data-el="design.canvas.view.canvas"]');
  expect(r.link.active).toBe(false);
  expect(r.tab.highlighted).toBeNull();
  expect(r.open()).toBe(false);
  expect(r.panel.browserRect()).toBeNull();
  expect(r.lines.some((l) => l.includes('"bye"'))).toBe(true);
  expect(r.lines).toContain('elanous-cells close browser');
  // a pick with no link goes where it always went: the chat input
  r.chatScripts.length = 0;
  r.pane.show(false);
  await pickInBrowser(r, 1);
  expect(r.chatScripts.some((c) => c.includes('Picked element'))).toBe(true);
});

test('a browser the person already had open is handed back open (side place), not closed', async () => {
  const r = await rig(true);
  expect(r.open()).toBe(true);
  await mount(r);
  await click('[data-el="design.canvas.view.browser"]');
  expect(r.panel.currentBrowserHost()).toBe('cell');
  await click('[data-el="design.canvas.view.canvas"]');
  expect(r.open()).toBe(true);
  expect(r.panel.currentBrowserHost()).toBe('side');
  expect(r.lines).not.toContain('elanous-cells close browser');
});

test('the column moving (resize) re-places the native view; unmounting the editor releases everything', async () => {
  const r = await rig();
  await mount(r);
  await click('[data-el="design.canvas.view.browser"]');
  expect(r.panel.browserRect()).toEqual({ x: 700, y: 120, width: 520, height: 640 });
  Object.assign(SLOT_RECT, { left: 300, width: 900 });
  await act(async () => { window.dispatchEvent(new window.Event('resize')); });
  expect(r.panel.browserRect()).toEqual({ x: 300, y: 120, width: 900, height: 640 });
  Object.assign(SLOT_RECT, { left: 700, width: 520 });
  await act(async () => { root.render(<div />); });
  expect(r.link.active).toBe(false);
  expect(r.open()).toBe(false);
});

test('the app page reloading ends the link: the editor says it is not connected and sends nothing more', async () => {
  const r = await rig();
  await mount(r);
  await click('[data-el="design.canvas.view.split"]');
  expect(r.link.active).toBe(true);
  await act(async () => { r.reloadPage(); await flush(); });
  expect(r.link.active).toBe(false);
  expect(q('[data-el="design.canvas.browser.status"]')!.textContent).toContain('연결하는 중');
  const before = r.lines.length;
  await click('[data-el="design.canvas.layer"][data-layer-id="btn"]');
  expect(r.lines.length).toBe(before);
});

test('hostile or malformed link lines do nothing: no throw, no highlight, no selection', async () => {
  const r = await rig();
  await mount(r);
  await click('[data-el="design.canvas.view.split"]');
  const calls = r.tab.highlightCalls.length;
  for (const line of ['elanous-design-browser {"kind":"highlight","selector":"a{color:red}"}', 'elanous-design-browser {"kind":"highlight","selector":"x;y"}', 'elanous-design-browser nope', 'elanous-design-browser {"kind":"evaluate","code":"1"}']) {
    expect(r.link.handleConsole(line)).toBe(true);
  }
  expect(r.tab.highlightCalls.length).toBe(calls);
  // a page-side forged selection with an unsafe selector or url never reaches the editor's selection
  await act(async () => { window.dispatchEvent(new (window as unknown as { CustomEvent: new (t: string, i: object) => Event }).CustomEvent('elanous:design-browser', { detail: { kind: 'selected', selector: 'a{b}', dataEl: 'signup.submit', url: PAGE } })); });
  await act(async () => { window.dispatchEvent(new (window as unknown as { CustomEvent: new (t: string, i: object) => Event }).CustomEvent('elanous:design-browser', { detail: { kind: 'selected', selector: 'h1', dataEl: 'signup.submit', url: 'javascript:1' } })); });
  expect(sel('btn')).toBe(false);
});

test('the chosen view is remembered across a remount while the browser follows it', async () => {
  const r = await rig();
  const storage = mem();
  await mount(r, storage);
  await click('[data-el="design.canvas.view.split"]');
  await act(async () => { root.unmount(); });
  expect(r.open()).toBe(false);
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
  await mount(r, storage);
  expect(q('[data-el="design.canvas.editor"]')!.getAttribute('data-view')).toBe('split');
  expect(r.open()).toBe(true);
});

test('picked selector follows its original URL across navigation and is restored on return', async () => {
  const r = await rig();
  await mount(r);
  await click('[data-el="design.canvas.view.split"]');
  expect(r.tab.highlighted).not.toBeNull();
  r.tab.url = 'http://localhost:3000/other';
  r.tab.emit('did-navigate', {}, r.tab.url);
  await act(async () => { await flush(); });
  expect(r.tab.highlighted).toBeNull();
  r.tab.url = PAGE;
  r.tab.emit('did-stop-loading');
  await act(async () => { await flush(); });
  expect(r.tab.highlighted).toBe(site!.window.document.querySelector('h1'));
});
