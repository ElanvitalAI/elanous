// DESIGN-BROWSER-ELEMENT-PICK (0.4.13 · ELANOUS-DESIGN.md §3 ED5/ED6) — the product path, offline.
// The real BrowserPane runs over a fake Electron whose CDP is answered by a JSDOM page (the only stand-in is the browser
// engine): toolbar «pick» → Overlay.inspectNodeRequested → BrowserPane.onPicked (its own DESCRIBE · STYLES · GUARD page
// functions) → ⋯ menu «Picked Element › Send to Canvas» → sendPickToDesignProject (the same receiver the desktop shell
// wires) → design-store under `<universe>/<project>/.elanous/design`.
//   C1  card pick → 1 layer in the board's latest frame · selector and size kept · colours become the board's tokens
//   E1  hidden element / element inside an iframe / the iframe itself / unreadable guard / page changed since the pick
//       → refused with a reason · 0 layers · board bytes unchanged
//   U1  the whole run makes 0 network requests (JSDOM resource loader + fetch counted)
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM, ResourceLoader } from 'jsdom';
import { PICK_GUARD_FUNCTION } from '../../../browser-shared/browser-element-pick.js';
import { BrowserPane, type BrowserPaneElectron, type BrowserPaneWindow } from '../../../../apps/desktop/src/browser-pane.js';
import { sendPickToDesignProject, type DesignBrowserPickResult } from '../../../../apps/desktop/src/design/browser-pick-to-layer.js';
import { createDesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import type { MenuItem } from '../../../../apps/desktop/src/browser-pane-menu.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const CELL = 'DESIGN-BROWSER-ELEMENT-PICK';
const BOARD = 'board-sim-browser-pick';

/** Active design system tokens on the board (bundled token names · values of a sample system). */
const THEME_TOKENS = {
  '--bg': '#ffffff',
  '--surface': '#f6f7f9',
  '--fg': '#111827',
  '--accent': '#2f6feb',
  '--accent-on': '#ffffff',
  '--font-body': 'Inter, system-ui, sans-serif',
  '--radius-md': '12px',
  '--text-base': '16px',
} as const;

/** Seeded site variants: card size and colours a little off the tokens (ΔE snapping is what is tested). */
const VARIANTS = [
  { w: 300, h: 160, bg: 'rgb(246, 247, 249)', fg: 'rgb(17, 24, 39)', expectFill: '--surface', expectFg: '--fg' },
  { w: 320.5, h: 180.25, bg: 'rgb(48, 112, 236)', fg: 'rgb(255, 255, 255)', expectFill: '--accent', expectFg: '--accent-on' },
  { w: 280, h: 140, bg: 'rgb(250, 250, 250)', fg: 'rgb(20, 24, 40)', expectFill: '--surface', expectFg: '--fg' },
] as const;

function siteHtml(v: (typeof VARIANTS)[number]): string {
  return `<!doctype html><html><head><title>Synthetic booking site</title><style>
    .booking-card { color: ${v.fg}; background-color: ${v.bg}; font-family: Inter, system-ui, sans-serif; font-size: 16px; border-radius: 12px; padding: 16px; }
    .promo { display: none; }
  </style></head><body><main>
    <div class="booking-card" data-sim-rect="24,96,${v.w},${v.h}"><h2>Room 204</h2><p>2 nights</p></div>
    <div class="promo" data-sim-rect="24,300,200,80">Hidden promo</div>
    <iframe class="map" data-sim-rect="360,96,400,300" srcdoc=""></iframe>
  </main></body></html>`;
}

export class CountingLoader extends ResourceLoader {
  requests = 0;
  override fetch(): null { this.requests++; return null; }
}

export function seedRect(el: Element, rect: readonly number[]): void {
  const [x = 0, y = 0, width = 0, height = 0] = rect;
  (el as Element & { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => ({
    x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}),
  }) as DOMRect;
  Object.defineProperty(el, 'innerText', { configurable: true, value: el.textContent ?? '' });
}

type Listener = (...args: unknown[]) => void;

/** A tab's webContents whose CDP is the JSDOM page: DOM.resolveNode / Runtime.callFunctionOn run the pane's page functions. */
export class PageWc {
  url = 'about:blank';
  attached = false;
  private readonly listeners = new Map<string, Listener[]>();
  private readonly cdpListeners = new Map<string, Listener[]>();
  /** backendNodeId → element (the «click» a person makes). */
  nodes = new Map<number, Element>();
  /** Set to make the guard page function fail (the «could not check» case). */
  failGuard = false;
  /** DESIGN-BROWSER-SPLIT-TOGGLE: the page DOM CDP DOM.querySelectorAll answers from, and what Overlay.highlightNode last outlined. */
  dom: Document | null = null;
  highlighted: Element | null = null;
  readonly highlightCalls: Array<Element | null> = [];
  private readonly queried = new Map<number, Element>();
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} };
  readonly session = {};
  readonly debugger = {
    isAttached: () => this.attached,
    attach: () => { this.attached = true; },
    on: (event: string, l: Listener) => { this.cdpListeners.set(event, [...(this.cdpListeners.get(event) ?? []), l]); },
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      if (method === 'DOM.resolveNode') {
        const id = Number(params?.backendNodeId);
        return this.nodes.has(id) ? { object: { objectId: String(id) } } : {};
      }
      if (method === 'Runtime.callFunctionOn') {
        const el = this.nodes.get(Number(params?.objectId));
        if (!el) throw new Error('No object with given id');
        const body = String(params?.functionDeclaration ?? '');
        if (this.failGuard && body === PICK_GUARD_FUNCTION) throw new Error('Execution context was destroyed');
        const win = el.ownerDocument.defaultView as unknown as { Function: FunctionConstructor };
        const args = ((params?.arguments as Array<{ value?: unknown }> | undefined) ?? []).map((a) => a.value);
        const value = (new win.Function(`return (${body});`)() as (...a: unknown[]) => unknown).apply(el, args);
        return { result: { value: JSON.parse(JSON.stringify(value ?? null)) } };
      }
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelectorAll') {
        const hits = this.dom?.querySelectorAll(String(params?.selector ?? '')) ?? [];
        const nodeIds = Array.from(hits, (hit) => {
          const id = 1000 + this.queried.size;
          this.queried.set(id, hit);
          return id;
        });
        return { nodeIds };
      }
      if (method === 'Overlay.highlightNode') { this.highlighted = this.queried.get(Number(params?.nodeId)) ?? null; this.highlightCalls.push(this.highlighted); return {}; }
      if (method === 'Overlay.hideHighlight') { this.highlighted = null; this.highlightCalls.push(null); return {}; }
      return {};
    },
  };
  /** A CDP event, as Chromium sends it. */
  cdpEvent(method: string, params: Record<string, unknown>): void { for (const l of this.cdpListeners.get('message') ?? []) l({}, method, params); }
  async loadURL(url: string) { this.url = url; }
  async loadFile() {}
  getURL() { return this.url; }
  getTitle() { return 'Synthetic booking site'; }
  isLoading() { return false; }
  stop() {}
  reload() {}
  focus() {}
  async executeJavaScript() { return true; }
  setWindowOpenHandler() {}
  on(event: string, l: Listener) { this.listeners.set(event, [...(this.listeners.get(event) ?? []), l]); }
  once(event: string, l: Listener) { this.on(event, l); }
  removeListener() {}
  isDestroyed() { return false; }
  emit(event: string, ...args: unknown[]) { for (const l of this.listeners.get(event) ?? []) l(...args); }
}

export function paneRig(home: string, appPageExec: (code: string) => Promise<unknown> | unknown = async () => true): { pane: BrowserPane; views: PageWc[]; clipboard: string[] } {
  const views: PageWc[] = [];
  const clipboard: string[] = [];
  const electron = {
    WebContentsView: class { webContents = new PageWc(); constructor() { views.push(this.webContents); } setBounds() {} },
    View: class { addChildView() {} removeChildView() {} setBounds() {} setBackgroundColor() {} },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {} }) },
    clipboard: { writeText: (t: string) => { clipboard.push(t); } },
    shell: { showItemInFolder() {} },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
  } as unknown as BrowserPaneElectron;
  const win = {
    webContents: { executeJavaScript: async (code: string) => appPageExec(code) },
    contentView: { addChildView() {}, removeChildView() {}, setBounds() {} },
    setContentView() {},
    getContentSize: () => [1200, 800] as [number, number],
    on: () => undefined,
    isDestroyed: () => false,
  } as unknown as BrowserPaneWindow;
  const pane = new BrowserPane(win, electron, () => {}, home, undefined, { has: async () => ({ username: false, password: false }), read: async () => ({}) });
  return { pane, views, clipboard };
}

export const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };

export function pickedElementAction(pane: BrowserPane, label: string): MenuItem | undefined {
  return pane.menuTemplate().find((row) => row.label?.startsWith('Picked Element'))?.submenu?.find((row) => row.label === label);
}

function layerCount(projectRoot: string): number {
  const board = createDesignStore({ projectRoot }).loadBoard(BOARD);
  return board ? board.frames.reduce((n, f) => n + f.layers.length, 0) : -1;
}

export interface BrowserPickSceneObservation {
  readonly core: DesignBrowserPickResult | null;
  readonly edgeNotes: Readonly<Record<string, string>>;
  readonly layersAfterCore: number;
  readonly layersAfterEdges: number;
  readonly networkRequests: number;
  readonly fetchCalls: number;
  readonly boardBytesStable: boolean;
}

export async function runDesignBrowserElementPickScene(
  ctx: Pick<SimWorldScenarioContext, 'seed' | 'recorder' | 'universeRoot'>,
): Promise<{ ok: boolean; diff: string; observation: BrowserPickSceneObservation }> {
  const v = VARIANTS[Math.abs(ctx.seed) % VARIANTS.length]!;
  const projectRoot = join(ctx.universeRoot, `design-browser-pick-${ctx.seed}`);
  const home = join(ctx.universeRoot, `design-browser-pick-home-${ctx.seed}`);
  mkdirSync(projectRoot, { recursive: true });
  mkdirSync(home, { recursive: true });
  const store = createDesignStore({ projectRoot, now: () => '2026-12-12T00:00:00.000Z' });
  // The person chose «Detail» as the frame: it is the board's first frame, where Send to Canvas puts the layer.
  store.saveBoard(createDesignBoard({
    id: BOARD, projectId: 'project-sim-browser-pick', title: 'Booking flow', themeTokens: THEME_TOKENS,
    frames: [
      { id: 'frame-detail', title: 'Detail', stepId: null, device: 'web', width: 1440, height: 900, layers: [] },
      { id: 'frame-home', title: 'Home', stepId: null, device: 'web', width: 1440, height: 900, layers: [] },
    ],
    updatedAt: '2026-12-12T00:00:00.000Z',
  }));

  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => { fetchCalls++; throw new Error('network is off in this scene'); }) as unknown as typeof fetch;
  const loader = new CountingLoader();
  const pageUrl = 'https://booking.sim.invalid/rooms';
  const dom = new JSDOM(siteHtml(v), { url: pageUrl, runScripts: 'outside-only', resources: loader, pretendToBeVisual: true });
  try {
    const doc = dom.window.document;
    for (const el of doc.querySelectorAll('[data-sim-rect]')) seedRect(el, (el.getAttribute('data-sim-rect') ?? '').split(',').map(Number));
    const frameEl = doc.querySelector('iframe.map') as HTMLIFrameElement;
    const inner = frameEl.contentDocument!;
    inner.body.innerHTML = '<button class="pin">Pin</button>';
    const pin = inner.querySelector('button.pin')!;
    seedRect(pin, [10, 10, 60, 28]);

    const { pane, views, clipboard } = paneRig(home);
    let last: DesignBrowserPickResult | null = null;
    const emptyRoot = join(ctx.universeRoot, `design-browser-pick-empty-${ctx.seed}`);
    mkdirSync(emptyRoot, { recursive: true });
    let targetRoot = projectRoot;
    pane.setDesignPickSink(async (pick, guard) => {
      const out = sendPickToDesignProject(targetRoot, pick, guard);
      last = out.result;
      return { note: out.note };
    });
    pane.show(false);
    const [toolbar, tab] = views as [PageWc, PageWc];
    tab.url = pageUrl;
    tab.nodes = new Map<number, Element>([[1, doc.querySelector('.booking-card')!], [2, doc.querySelector('.promo')!], [3, pin], [4, frameEl]]);

    /** A person: Pick in the toolbar → click node `id` on the page → ⋯ › Picked Element › Send to Canvas. */
    const pickAndSend = async (id: number): Promise<void> => {
      last = null;
      toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick');
      await flush();
      tab.cdpEvent('Overlay.inspectNodeRequested', { backendNodeId: id });
      await flush();
      const row = pickedElementAction(pane, 'Send to Canvas');
      if (!row?.enabled) return;
      row.click?.();
      await flush();
    };
    const notes: string[] = [];
    const sendAndNote = async (id: number): Promise<string> => {
      await pickAndSend(id);
      const r = last as DesignBrowserPickResult | null;
      const note = r ? (r.status === 'added' ? `added ${r.layer.id}` : `refused ${r.code}: ${r.reason}`) : 'no result';
      notes.push(note);
      return note;
    };

    // C1 — the card.
    await sendAndNote(1);
    const core = last as DesignBrowserPickResult | null;
    pickedElementAction(pane, 'Copy Color')?.click?.();
    pickedElementAction(pane, 'Copy Font')?.click?.();
    const layersAfterCore = layerCount(projectRoot);
    const bytesBefore = readFileSync(store.boardPath(BOARD), 'utf8');

    // E1 — hidden · inside the iframe · the iframe itself · guard unreadable · page moved on since the pick.
    const edgeNotes: Record<string, string> = {};
    edgeNotes.hidden = await sendAndNote(2);
    edgeNotes.inFrame = await sendAndNote(3);
    edgeNotes.frameItself = await sendAndNote(4);
    tab.failGuard = true;
    edgeNotes.unverified = await sendAndNote(1);
    tab.failGuard = false;
    const emptyBefore = readdirSync(emptyRoot);
    targetRoot = emptyRoot;
    edgeNotes.emptyProject = await sendAndNote(1);
    const emptyResult = last as DesignBrowserPickResult | null;
    const emptyStable = JSON.stringify(readdirSync(emptyRoot)) === JSON.stringify(emptyBefore);
    targetRoot = projectRoot;
    toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick');
    await flush();
    tab.cdpEvent('Overlay.inspectNodeRequested', { backendNodeId: 1 });
    await flush();
    tab.url = 'https://booking.sim.invalid/checkout';
    last = null;
    edgeNotes.pageChanged = (await pane.sendPickToCanvas()) + (last ? ' (sink called)' : '');

    const layersAfterEdges = layerCount(projectRoot);
    const boardBytesStable = readFileSync(store.boardPath(BOARD), 'utf8') === bytesBefore;
    const observation: BrowserPickSceneObservation = { core, edgeNotes, layersAfterCore, layersAfterEdges, networkRequests: loader.requests, fetchCalls, boardBytesStable };
    ctx.recorder.event('design.browser-pick', {
      cell: CELL, seed: ctx.seed, core: notes[0] ?? null, edges: edgeNotes, clipboard, layersAfterCore, layersAfterEdges, network: loader.requests + fetchCalls,
    });

    const saved = store.loadBoard(BOARD);
    const savedLayer = saved?.frames.find((f) => f.id === 'frame-detail')?.layers[0];
    const sel = savedLayer?.pickedFrom?.selector ?? '';
    const expectedColors = [
      'color: rgb(17, 24, 39);\nbackground-color: rgb(246, 247, 249);',
      'color: rgb(255, 255, 255);\nbackground-color: rgb(48, 112, 236);',
      'color: rgb(20, 24, 40);\nbackground-color: rgb(250, 250, 250);',
    ][Math.abs(ctx.seed) % VARIANTS.length];
    const checks: Record<string, boolean> = {
      'ED6 clipboard': clipboard.length === 2 && clipboard[0] === expectedColors &&
        clipboard[1] === 'font-family: Inter, system-ui, sans-serif;\nfont-size: 16px;\npadding: 16px;',
      'C1 added via pane': core?.status === 'added' && core.frameId === 'frame-detail',
      'C1 one layer': layersAfterCore === 1 && (saved?.frames.find((f) => f.id === 'frame-home')?.layers.length ?? -1) === 0,
      'C1 selector kept': sel === 'div.booking-card:nth-of-type(1)' && doc.querySelectorAll(sel).length === 1 && doc.querySelector(sel) === doc.querySelector('.booking-card'),
      'C1 size kept': savedLayer?.bounds?.width === v.w && savedLayer?.bounds?.height === v.h && savedLayer?.bounds?.x === 24 && savedLayer?.bounds?.y === 96,
      'C1 editable kind': savedLayer?.kind === 'container' && Boolean(savedLayer?.dataEl) && savedLayer?.pickedFrom?.url === pageUrl,
      'C1 colours → tokens': savedLayer?.tokenRefs.fill === v.expectFill && savedLayer?.tokenRefs.foreground === v.expectFg,
      'C1 type → tokens': savedLayer?.tokenRefs.font === '--font-body' && savedLayer?.tokenRefs.radius === '--radius-md' && savedLayer?.tokenRefs.fontSize === '--text-base',
      'E1 hidden refused': /^refused hidden: .*display: none/u.test(edgeNotes.hidden ?? ''),
      'E1 iframe content refused': /^refused in-frame: .*iframe/u.test(edgeNotes.inFrame ?? ''),
      'E1 iframe itself refused': /^refused frame-element:/u.test(edgeNotes.frameItself ?? ''),
      'E1 unverified refused': /^refused unverified:/u.test(edgeNotes.unverified ?? ''),
      'E1 empty project refused without writes': emptyResult?.status === 'refused' && emptyResult.code === 'no-board' && emptyResult.layersAdded === 0 && Boolean(emptyResult.reason) && emptyStable,
      'E1 page changed refused': /page changed/u.test(edgeNotes.pageChanged ?? '') && !/sink called/u.test(edgeNotes.pageChanged ?? ''),
      'E1 zero layers': layersAfterEdges === 1 && boardBytesStable,
      'U1 network 0': loader.requests === 0 && fetchCalls === 0,
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return { ok: failed.length === 0, diff: failed.length ? `failed: ${failed.join(' · ')} :: ${JSON.stringify({ notes, edgeNotes, savedLayer, clipboard })}` : '', observation };
  } finally {
    dom.window.close();
    globalThis.fetch = realFetch;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-BROWSER-ELEMENT-PICK',
  title: 'BrowserPane pick → Send to Canvas → one Design layer (selector · size · tokens) · hidden/iframe/stale refused · network 0',
  async run(ctx) {
    const result = await runDesignBrowserElementPickScene(ctx);
    return result.ok ? { ok: true } : { ok: false, reason: 'browser pick did not become the expected Design layer', diff: result.diff };
  },
}];
