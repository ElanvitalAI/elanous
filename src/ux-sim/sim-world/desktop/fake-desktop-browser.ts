// Fake Electron devices for the desktop built-in browser sim scenes (ELANOUS-BROWSER-POPOUT · -CHROME · -INTEGRATE): views that
// really move between containers, a BaseWindow that really closes, a cookie jar per partition, zoom, find-in-page over the
// page's text, downloads, key input and a native menu that records its rows. The REAL BrowserPane runs on top.
import type { PaneSession } from '../../../../apps/desktop/src/browser-pane-types.js';
import { BrowserPane, type BrowserPaneElectron, type BrowserPaneHost, type BrowserPaneWindow, type MenuItem } from '../../../../apps/desktop/src/browser-pane.js';

export type Listener = (...args: any[]) => void;
export type Rect = { x: number; y: number; width: number; height: number };

export class Emitter {
  listeners = new Map<string, Listener[]>();
  on(event: string, listener: Listener) { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); return this; }
  once(event: string, listener: Listener) {
    const wrapped: Listener = (...args) => { this.removeListener(event, wrapped); listener(...args); };
    return this.on(event, wrapped);
  }
  removeListener(event?: string, listener?: Listener) {
    if (event && listener) this.listeners.set(event, (this.listeners.get(event) ?? []).filter((l) => l !== listener));
    return this;
  }
  emit(event: string, ...args: unknown[]) { for (const l of this.listeners.get(event) ?? []) l(...args); }
}

/** One cookie jar per partition — the same partition = the same jar (Electron's session.fromPartition). */
export const jars = new Map<string, Map<string, string>>();
const jar = (partition: string) => { let j = jars.get(partition); if (!j) { j = new Map(); jars.set(partition, j); } return j; };

export class FakeWebContents extends Emitter {
  url = 'about:blank';
  loads: string[] = [];
  scripts: string[] = [];
  attached = false;
  destroyed = false;
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} };
  readonly session: { partition: string; cookies: Map<string, string> };
  readonly debugger = {
    isAttached: () => this.attached,
    attach: () => { this.attached = true; },
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('input[type=password]')) {
        return { result: { value: { passwordFields: 0, otpFields: 0, frameUrls: [], url: this.url } } };
      }
      if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: String(this.loads.length), role: { value: 'heading' }, name: { value: 'Inbox' } }] };
      return {};
    },
    on() {},
  };
  constructor(partition: string) { super(); this.session = { partition, cookies: jar(partition) }; }
  /** The page's visible text (find-in-page counts matches in it). */
  text = '';
  zoomLevel = 0;
  closed = false;
  findCalls: Array<{ text: string; forward?: boolean; findNext?: boolean }> = [];
  private ordinal = 0;
  async loadURL(url: string) { this.url = url; this.loads.push(url); this.emit('did-navigate', {}, url); }
  setZoomLevel(level: number) { this.zoomLevel = level; }
  getZoomLevel() { return this.zoomLevel; }
  findInPage(text: string, options: { forward?: boolean; findNext?: boolean } = {}) {
    this.findCalls.push({ text, ...options });
    const matches = text ? this.text.toLowerCase().split(text.toLowerCase()).length - 1 : 0;
    this.ordinal = matches === 0 ? 0 : options.findNext ? ((this.ordinal + (options.forward === false ? matches - 1 : 1) - 1) % matches) + 1 : 1;
    this.emit('found-in-page', {}, { matches, activeMatchOrdinal: this.ordinal });
    return this.findCalls.length;
  }
  stopFindInPage() { this.ordinal = 0; }
  close() { this.closed = true; this.destroyed = true; }
  /** A key press the way Electron's before-input-event delivers it; returns whether the browser took it. */
  press(input: { key: string; meta?: boolean; control?: boolean; shift?: boolean; alt?: boolean }): boolean {
    let taken = false;
    this.emit('before-input-event', { preventDefault: () => { taken = true; } }, { type: 'keyDown', ...input });
    return taken;
  }
  loadedFile: string | null = null;
  async loadFile(path: string) { this.loadedFile = path; }
  getURL() { return this.url; }
  getTitle() { return this.url.includes('mail') ? 'Inbox' : 'Page'; }
  isLoading() { return false; }
  stop() {}
  reload() {}
  focus() {}
  async executeJavaScript(code: string) { this.scripts.push(code); return true; }
  openHandler: ((d: { url: string; disposition?: string }) => unknown) | null = null;
  setWindowOpenHandler(h: (d: { url: string; disposition?: string }) => unknown) { this.openHandler = h; }
  isDestroyed() { return this.destroyed; }
}

export class FakeContainer {
  children: FakeView[] = [];
  background = '';
  constructor(readonly name: string) {}
  addChildView(view: FakeView) {
    view.parent?.removeChildView(view);
    this.children.push(view);
    view.parent = this;
  }
  removeChildView(view: FakeView) {
    this.children = this.children.filter((v) => v !== view);
    if (view.parent === this) view.parent = null;
  }
  setBounds() {}
  setBackgroundColor(color: string) { this.background = color; }
}

export class FakeView {
  parent: FakeContainer | null = null;
  bounds: Rect | null = null;
  readonly webContents: FakeWebContents;
  constructor(options: { webPreferences: Record<string, unknown> }) {
    this.webContents = new FakeWebContents(String(options.webPreferences.partition ?? 'chrome'));
  }
  setBounds(b: Rect) { this.bounds = b; }
}

export class FakeBaseWindow extends Emitter {
  menu: unknown = null;
  setMenu(menu: unknown) { this.menu = menu; }
  setAutoHideMenuBar() {}
  contentView = new FakeContainer('popout');
  setContentView(view: FakeContainer) { this.contentView = view; }
  destroyed = false;
  focused = 0;
  title = '';
  bounds: Rect;
  constructor(readonly options: Record<string, unknown>) {
    super();
    this.bounds = { x: Number(options.x), y: Number(options.y), width: Number(options.width), height: Number(options.height) };
  }
  getContentSize() { return [this.bounds.width, this.bounds.height - 28]; }
  getBounds() { return { ...this.bounds }; }
  setTitle(t: string) { this.title = t; }
  focus() { this.focused += 1; }
  close() {
    if (this.destroyed) return;
    this.emit('close', { preventDefault() {} });
    this.destroyed = true;
    // Electron destroys what is still inside a closed window.
    for (const v of this.contentView.children) if (v.webContents) v.webContents.destroyed = true;
    this.emit('closed');
  }
  isDestroyed() { return this.destroyed; }
}

export interface Rig {
  pane: BrowserPane;
  views: FakeView[];
  windows: FakeBaseWindow[];
  mainRoot: FakeContainer;
  hostCalls: boolean[];
  clipboard: string[];
  shown: string[];
  menus: MenuItem[][];
  logs?: string[];
  session: FakeSession;
}

/** The browser partition's session: records permission handlers, `download(name)` plays one will-download → done. As in Electron, the
 *  event can be stopped and names the page that asked (`source`): the pane saves a file only for a page the person holds. */
export class FakeSession extends Emitter {
  requestPermission?: (...args: [...Parameters<Parameters<PaneSession['setPermissionRequestHandler']>[0]>, unknown]) => void;
  checkPermission?: (...args: [...Parameters<Parameters<PaneSession['setPermissionCheckHandler']>[0]>, string, unknown]) => boolean;
  setPermissionRequestHandler(handler: NonNullable<FakeSession['requestPermission']>) { this.requestPermission = handler; }
  setPermissionCheckHandler(handler: NonNullable<FakeSession['checkPermission']>) { this.checkPermission = handler; }
  /** Simulate a download; returns where the app saved it. Writes the file so the next one with the same name clashes. */
  /** Start a download without finishing it (two can run at once); `finish` writes the file and completes it. */
  startDownload(name: string, source: FakeWebContents): { path: string; finish(write: (path: string) => void): void } {
    let saved = '';
    const item = new Emitter() as Emitter & { getFilename(): string; setSavePath(p: string): void };
    item.getFilename = () => name;
    item.setSavePath = (p: string) => { saved = p; };
    this.emit('will-download', { preventDefault() {} }, item, source);
    return { path: saved, finish: (write) => { write(saved); item.emit('done', {}, 'completed'); } };
  }
  download(name: string, write: (path: string) => void, source: FakeWebContents): string {
    let saved = '';
    const item = new Emitter() as Emitter & { getFilename(): string; setSavePath(p: string): void };
    item.getFilename = () => name;
    item.setSavePath = (p: string) => { saved = p; };
    let stopped = false;
    this.emit('will-download', { preventDefault() { stopped = true; } }, item, source);
    if (stopped) return '';
    write(saved);
    item.emit('done', {}, 'completed');
    return saved;
  }
}

export function rig(home: string, opts: {
  baseWindow?: boolean;
  displays?: Rect[];
  showMessageBox?: NonNullable<BrowserPaneElectron['dialog']>['showMessageBox'];
} = {}): Rig & { logs: string[] } {
  const views: FakeView[] = [];
  const windows: FakeBaseWindow[] = [];
  const clipboard: string[] = [];
  const shown: string[] = [];
  const menus: MenuItem[][] = [];
  const session = new FakeSession();
  const logs: string[] = [];
  let mainRoot = new FakeContainer('main-app');
  const displays = (opts.displays ?? [{ x: 0, y: 25, width: 1440, height: 875 }]).map((workArea) => ({ workArea }));
  const electron = {
    WebContentsView: class extends FakeView { constructor(o: { webPreferences: Record<string, unknown> }) { super(o); views.push(this); } },
    View: class extends FakeContainer { constructor() { super('main-root'); } },
    ...(opts.baseWindow === false ? {} : { BaseWindow: class extends FakeBaseWindow { constructor(o: Record<string, unknown>) { super(o); windows.push(this); } } }),
    screen: { getPrimaryDisplay: () => displays[0]!, getAllDisplays: () => displays },
    session: { fromPartition: () => session },
    clipboard: { writeText: (t: string) => { clipboard.push(t); } },
    shell: { showItemInFolder: (p: string) => { shown.push(p); } },
    Menu: { buildFromTemplate: (template: MenuItem[]) => ({ popup: () => { menus.push(template); } }) },
    dialog: { showMessageBox: opts.showMessageBox ?? (async () => ({ response: 2 })) },
  } as unknown as BrowserPaneElectron;
  const win = {
    webContents: { executeJavaScript: async () => true },
    get contentView() { return mainRoot; },
    setContentView(v: FakeContainer) { mainRoot = v; },
    getContentSize: () => [1400, 900], on() {}, isDestroyed: () => false,
  } as unknown as BrowserPaneWindow;
  const vault = { has: async () => ({ username: false, password: false }), read: async () => ({}) };
  const pane = new BrowserPane(win, electron, (line) => { logs.push(line); }, home, undefined, vault);
  const hostCalls: boolean[] = [];
  // The right panel: gives the browser a rect while it is open in the panel, re-lays on every change.
  let panelOpen = false;
  const host: BrowserPaneHost = {
    browserRect: () => (panelOpen ? { x: 800, y: 40, width: 600, height: 860 } : null),
    browserChanged: (open) => { hostCalls.push(open); panelOpen = open; pane.layout(); },
  };
  pane.attachHost(host);
  return { pane, views, windows, get mainRoot() { return mainRoot; }, hostCalls, clipboard, shown, menus, session, logs };
}

export const toolbarOf = (r: Rig) => r.views[0]!;
export const lastToolbarState = (r: Rig, key: string): unknown => {
  for (const code of [...toolbarOf(r).webContents.scripts].reverse()) {
    const m = /window\.__eln\.set\((.*)\)$/.exec(code);
    if (!m) continue;
    const state = JSON.parse(m[1]!) as Record<string, unknown>;
    if (key in state) return state[key];
  }
  return undefined;
};


/** Feed the real page's navigation to BrowserPane and apply its reply scripts to the DOM. */
export async function mountToolbar(r: Rig) {
  const { mountToolbarPage } = await import('../../../harness/browser-act.js');
  const wc = toolbarOf(r).webContents;
  if (!wc.loadedFile) throw new Error('BrowserPane did not load a toolbar page');
  const page = await mountToolbarPage(wc.loadedFile, (target) => {
    wc.emit('will-navigate', { preventDefault() {} }, target);
  });
  const execute = wc.executeJavaScript;
  try {
    for (const script of wc.scripts) page.evaluate(script);
    wc.executeJavaScript = (script) => {
      page.evaluate(script);
      return execute.call(wc, script);
    };
  } catch (error) {
    page.close();
    throw error;
  }
  return {
    ...page,
    close() {
      wc.executeJavaScript = execute;
      page.close();
    },
  };
}
