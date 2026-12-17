// DESIGN-BROWSER-SPLIT-TOGGLE (ELANOUS-DESIGN.md §3 ED5) — canvas only · side by side · browser only, run on the product path.
// Real: the editor's desktop bridge (apps/pwa/src/lib/design/desktop-browser-bridge.ts) · the Design wire
// (src/design/browser-link.ts) · RightPanel (cells wire · placement of the native view) · BrowserPane (CDP highlight · the
// toolbar's pick → onPicked) · DesignBrowserLink · the board saved through design-store · the selection mapping the editor
// uses (design/browser-split.ts). Stand-ins (the engine only): the browser's page is JSDOM answering CDP, Electron's views are
// fakes, the app page is a tiny event target. The React editor itself is covered by DesignBrowserSplit.integration.test.tsx.
//   P1  the view chosen per board is still there after a reopen (file-backed storage) · another board keeps its own
//   M1  mount: the native browser is placed at the editor column's rect · the link is on and the bridge says connected
//   S1  every linked layer: layer → highlight → the SAME element is outlined on the page → pick that element in the browser
//       → the editor side gets it back as the same layer (data-el id of the nearest ancestor · or the picked-from selector)
//   R1  unlinked layer · page element no layer stands for · board with no links («Source map unavailable») · a selector that
//       finds nothing · hostile link lines → refused with a reason, nothing outlined, nothing selected
//   L1  leaving the browser views: the link is off · the outline is gone · the browser is closed (or handed back open when
//       the person had it open) · a pick afterwards goes to the chat input again
//   U1  0 network requests
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM, ResourceLoader } from 'jsdom';
import { createDesignBoard, type DesignBoard, type DesignLayer } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import {
  DESIGN_SPLIT_MODES, SPLIT_MODE_SHOWS, browserElementToLayer, layerToBrowserElement, loadSplitMode, saveSplitMode,
  type BrowserElementRef, type SplitModeStorage,
} from '../../../design/browser-split.js';
import { createDesktopBrowserBridge, type BridgeEnv } from '../../../../apps/pwa/src/lib/design/desktop-browser-bridge.js';
import { DesignBrowserLink } from '../../../../apps/desktop/src/design/browser-link.js';
import { RightPanel, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { PageWc, flush, paneRig, seedRect } from '../design/design-browser-element-pick.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const CELL = 'DESIGN-BROWSER-SPLIT-ROUNDTRIP';
const PAGE_URL = 'http://localhost:3000/';

class CountingLoader extends ResourceLoader {
  requests = 0;
  override fetch(): null { this.requests++; return null; }
}

/** localStorage-shaped file: what a reopened app reads back. */
function fileStorage(path: string): SplitModeStorage {
  const read = (): Record<string, string> => { try { return JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>; } catch { return {}; } };
  return { getItem: (k) => read()[k] ?? null, setItem: (k, v) => { writeFileSync(path, JSON.stringify({ ...read(), [k]: v })); } };
}

function syntheticBoard(seed: number, linked: boolean, id: string): { board: DesignBoard; linkedIds: string[]; cards: number } {
  const cards = 2 + (seed % 3);
  const children: DesignLayer[] = [{ id: 'cta', name: 'Submit', kind: 'button', tokenRefs: {}, ...(linked ? { dataEl: 'signup.submit' } : {}) }];
  for (let i = 0; i < cards; i++) {
    children.push({ id: `card-${i}`, name: `Card ${i}`, kind: 'container', tokenRefs: {}, ...(linked ? { pickedFrom: { url: PAGE_URL, selector: `section.card:nth-of-type(${i + 1})` } } : {}) });
  }
  children.push({ id: 'note', name: 'Note', kind: 'text', tokenRefs: {} }); // never linked
  return {
    board: createDesignBoard({
      id, projectId: 'sim-project', title: 'Split sim', updatedAt: '2026-12-13T00:00:00.000Z', themeTokens: { '--surface': '#ffffff' },
      frames: [{ id: 'f1', title: 'Signup', stepId: null, device: 'web', width: 1440, height: 900, layers: [{ id: 'root', name: 'Signup', kind: 'container', tokenRefs: {}, children }] }],
    }),
    linkedIds: children.filter((c) => c.dataEl || c.pickedFrom).map((c) => c.id),
    cards,
  };
}

const pageHtml = (cards: number): string =>
  `<!doctype html><html><body><main>${Array.from({ length: cards }, (_, i) => `<section class="card"><h2>Card ${i}</h2></section>`).join('')}`
  + '<button data-el="signup.submit"><span class="label">Submit</span></button><footer>fine print</footer></main></body></html>';

export async function runDesignBrowserSplitToggleScene(ctx: Pick<SimWorldScenarioContext, 'seed' | 'random' | 'universeRoot' | 'recorder'>) {
  const fails: string[] = [];
  const root = join(ctx.universeRoot, 'project');
  const home = join(ctx.universeRoot, 'home');
  mkdirSync(root, { recursive: true });
  mkdirSync(home, { recursive: true });
  const store = createDesignStore({ projectRoot: root, now: () => '2026-12-13T00:00:00.000Z' });
  const linked = syntheticBoard(ctx.seed, true, `split-linked-${ctx.seed}`);
  const bare = syntheticBoard(ctx.seed, false, `split-bare-${ctx.seed}`);
  store.saveBoard(linked.board);
  store.saveBoard(bare.board);

  // ── P1 — the view per board, reopened from disk ───────────────────────────────────────────────────────────────────
  const storagePath = join(ctx.universeRoot, 'local-storage.json');
  const modeA = DESIGN_SPLIT_MODES[Math.floor(ctx.random() * DESIGN_SPLIT_MODES.length)]!;
  const modeB = DESIGN_SPLIT_MODES[(DESIGN_SPLIT_MODES.indexOf(modeA) + 1) % DESIGN_SPLIT_MODES.length]!;
  if (loadSplitMode(fileStorage(storagePath), linked.board.id) !== 'canvas') fails.push('P1 default is not canvas only');
  saveSplitMode(fileStorage(storagePath), linked.board.id, modeA);
  saveSplitMode(fileStorage(storagePath), bare.board.id, modeB);
  const reopenedStore = createDesignStore({ projectRoot: root });
  const reopened = fileStorage(storagePath);
  if (loadSplitMode(reopened, linked.board.id) !== modeA || loadSplitMode(reopened, bare.board.id) !== modeB) fails.push('P1 views not remembered per board');
  const board = reopenedStore.loadBoard(linked.board.id)!;
  const bareBoard = reopenedStore.loadBoard(bare.board.id)!;

  // ── the product pieces ────────────────────────────────────────────────────────────────────────────────────────────
  const loader = new CountingLoader();
  const dom = new JSDOM(pageHtml(linked.cards), { url: PAGE_URL, resources: loader, runScripts: 'outside-only' });
  const doc = dom.window.document;
  for (const el of doc.querySelectorAll('h2, section, button, .label, footer')) seedRect(el, [10, 10, 100, 30]);
  try {
    // The app page: an event target the bridge listens on; main's executeJavaScript runs its scripts here.
    const listeners = new Map<string, Array<(e: { detail?: unknown }) => void>>();
    const fakeWindow = { dispatchEvent: (e: { type: string; detail?: unknown }) => { for (const l of listeners.get(e.type) ?? []) l(e); return true; } };
    class CustomEvt { constructor(readonly type: string, init: { detail?: unknown }) { this.detail = init.detail; } detail?: unknown; }
    const chatScripts: string[] = [];
    const runInPage = (code: string): unknown => {
      // A plain pick reaches the chat as one selection chip (attachSelectionChipScript · #46770 — it used to be typed into the
      // input, appendToChatInputScript). Both count as «went to the chat»; the chat accepts the chip (the event is consumed).
      if (code.includes("'elanous:browser-selection'")) { chatScripts.push(code); return true; }
      if (code.includes("querySelectorAll('textarea')")) { chatScripts.push(code); return false; }
      // Other events are `window.dispatchEvent(new CustomEvent(…))`.
      if (!code.startsWith('window.dispatchEvent(')) return null; // layout probes of the right panel · nothing to answer
      try { new Function('window', 'CustomEvent', code)(fakeWindow, CustomEvt); } catch { return false; }
      return true;
    };
    const slotRect = { left: 640 + Math.floor(ctx.random() * 40), top: 96, width: 560, height: 700 };
    const slot = { getBoundingClientRect: () => ({ ...slotRect, x: slotRect.left, y: slotRect.top, right: slotRect.left + slotRect.width, bottom: slotRect.top + slotRect.height }) } as unknown as HTMLElement;

    const { pane, views } = paneRig(join(home, 'pane'), (code) => runInPage(code));
    pane.show(false); pane.hide();
    const [toolbar, tab] = views as [PageWc, PageWc];
    tab.url = PAGE_URL;
    tab.dom = doc;
    const nodeOf = (sel: string): Element => doc.querySelector(sel)!;
    tab.nodes = new Map<number, Element>([[1, nodeOf('section.card')], [2, nodeOf('.label')], [3, nodeOf('footer')], ...Array.from(doc.querySelectorAll('section.card'), (el, i) => [10 + i, el] as [number, Element])]);
    const alreadyOpen = ctx.seed % 2 === 0; // some people had the side browser open before they came to the editor
    const panel = new RightPanel({
      electron: { WebContentsView: class { webContents = { on() { return this; }, async loadFile() {}, async loadURL() {}, async executeJavaScript() {}, setWindowOpenHandler() {}, isDestroyed: () => false }; setBounds() {} setBackgroundColor() {} }, shell: { showItemInFolder() {}, openPath: async () => '' } } as unknown as RightPanelElectron,
      window: { contentView: { addChildView() {}, removeChildView() {} }, getContentSize: () => [1440, 900], on: () => undefined, isDestroyed: () => false } as unknown as RightPanelWindow,
      appView: { setBounds() {} }, appPage: { executeJavaScript: async (c: string) => runInPage(c) },
      browser: pane, stateDir: join(home, 'panel'), log: () => undefined, htmlDir: join(home, 'html'), workUrl: () => null,
    });
    if (alreadyOpen) panel.command({ cmd: 'show', pane: 'browser' });
    const link = new DesignBrowserLink({ pane: () => pane, appPage: () => ({ executeJavaScript: async (c: string) => runInPage(c) }) });
    const lines: string[] = [];
    const env: BridgeEnv = {
      addEventListener: (t, l) => { listeners.set(t, [...(listeners.get(t) ?? []), l]); },
      removeEventListener: (t, l) => { listeners.set(t, (listeners.get(t) ?? []).filter((x) => x !== l)); },
      // the app page's console → main, in features/browser/index.ts order: the Design link first, then the cells wire
      say: (line) => { lines.push(line); if (!link.handleConsole(line)) panel.appConsole(line); },
      watchRect: () => () => undefined,
    };
    const bridge = createDesktopBrowserBridge(env);
    const selected: BrowserElementRef[] = [];
    bridge.onElementSelected((e) => selected.push(e));
    const settle = async () => { await flush(); };

    // ── M1 — the browser view is on: mount the column ─────────────────────────────────────────────────────────────
    const browserShows = (m: typeof modeA) => SPLIT_MODE_SHOWS[m].browser;
    const viewForRun = DESIGN_SPLIT_MODES.find((m) => browserShows(m) && m !== 'canvas')!;
    bridge.mount!(slot);
    await settle();
    const placed = panel.browserRect();
    if (!bridge.connected || !link.active) fails.push(`M1 link not up (bridge ${bridge.connected} · main ${link.active})`);
    if (!placed || placed.x !== slotRect.left || placed.y !== slotRect.top || placed.width !== slotRect.width || placed.height !== slotRect.height) fails.push(`M1 native view at ${JSON.stringify(placed)} want ${JSON.stringify(slotRect)}`);
    if (!panel.currentPanels().browser || panel.currentBrowserHost() !== 'cell') fails.push('M1 browser not open in the editor cell');

    // ── S1 — layer ⇄ element round trip on the product path ───────────────────────────────────────────────────────
    let roundTrips = 0;
    for (const id of linked.linkedIds) {
      const down = layerToBrowserElement(board, 'f1', id);
      if (!down.ok) { fails.push(`S1 ${id} → browser refused: ${down.reason}`); continue; }
      bridge.highlight(down.selector);
      await settle();
      const expected = doc.querySelector(down.selector);
      if (!expected || tab.highlighted !== expected) { fails.push(`S1 ${id}: outlined ${tab.highlighted?.tagName ?? 'nothing'} for ${down.selector}`); continue; }
      // the person picks that element (a click inside it: its label, for the button) in the browser
      const target = id === 'cta' ? 2 : 10 + Number(id.slice('card-'.length));
      const before = selected.length;
      toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick');
      await settle();
      tab.cdpEvent('Overlay.inspectNodeRequested', { backendNodeId: target });
      await settle();
      const got = selected[before];
      const up = got ? browserElementToLayer(board, got) : null;
      if (!up || !up.ok || up.layerId !== id) fails.push(`S1 ${id}: pick came back as ${up ? (up.ok ? up.layerId : up.reason) : 'nothing'}`);
      else roundTrips++;
    }
    if (chatScripts.length !== 0) fails.push(`S1 ${chatScripts.length} picks were typed into the chat while the link was on`);

    // ── R1 — refusals ─────────────────────────────────────────────────────────────────────────────────────────────
    const unlinked = layerToBrowserElement(board, 'f1', 'note');
    if (unlinked.ok || unlinked.code !== 'layer-unlinked' || !unlinked.reason.includes('Note')) fails.push('R1 unlinked layer not refused with its name');
    bridge.highlight(null);
    await settle();
    if (tab.highlighted !== null) fails.push('R1 an unlinked layer left an outline');
    const before = selected.length;
    toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick');
    await settle();
    tab.cdpEvent('Overlay.inspectNodeRequested', { backendNodeId: 3 }); // footer: no layer stands for it
    await settle();
    const stray = selected[before] ? browserElementToLayer(board, selected[before]!) : null;
    if (!stray || stray.ok || stray.code !== 'element-unmapped') fails.push('R1 an element no layer stands for was mapped');
    const noMap = layerToBrowserElement(bareBoard, 'f1', 'cta');
    if (noMap.ok || noMap.code !== 'no-source-map' || !/Source map unavailable/u.test(noMap.reason)) fails.push('R1 board without links did not say «source map unavailable»');
    const noMapUp = selected[before] ? browserElementToLayer(bareBoard, selected[before]!) : null;
    if (!noMapUp || noMapUp.ok || noMapUp.code !== 'no-source-map') fails.push('R1 browser → layer on a board without links was mapped');
    bridge.highlight('section.does-not-exist');
    await settle();
    if (tab.highlighted !== null) fails.push('R1 a selector that finds nothing outlined something');
    const calls = tab.highlightCalls.length;
    for (const hostile of ['elanous-design-browser {"kind":"highlight","selector":"a{color:red}"}', 'elanous-design-browser {"kind":"eval","code":"1"}', 'elanous-design-browser garbage']) link.handleConsole(hostile);
    await settle();
    if (tab.highlightCalls.length !== calls) fails.push('R1 a hostile link line reached the browser');

    // ── L1 — leaving the browser views ────────────────────────────────────────────────────────────────────────────
    bridge.highlight(layerToBrowserElement(board, 'f1', 'cta').ok ? '[data-el="signup.submit"]' : null);
    await settle();
    bridge.mount!(null);
    await settle();
    const handedBackOpen = panel.currentPanels().browser;
    if (link.active) fails.push('L1 link still on after the editor left');
    if (tab.highlighted !== null) fails.push('L1 outline left behind');
    if (panel.browserRect() !== null && !alreadyOpen) fails.push('L1 native view still placed at the editor column');
    if (handedBackOpen !== alreadyOpen) fails.push(`L1 browser open=${handedBackOpen} after leaving, wanted ${alreadyOpen} (it was ${alreadyOpen ? 'open' : 'closed'} before)`);
    if (alreadyOpen && panel.currentBrowserHost() !== 'side') fails.push('L1 an already-open browser was not handed back to the side place');
    chatScripts.length = 0;
    pane.show(false);
    toolbar.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://pick');
    await settle();
    tab.cdpEvent('Overlay.inspectNodeRequested', { backendNodeId: 1 });
    await settle();
    if (!chatScripts.some((c) => c.includes('section.card'))) fails.push('L1 a pick after leaving did not go to the chat input');
    const selectedAfter = selected.length;
    bridge.dispose();

    // ── U1 ────────────────────────────────────────────────────────────────────────────────────────────────────────
    if (loader.requests !== 0) fails.push(`U1 ${loader.requests} network requests`);

    ctx.recorder.event('design.browser-split-toggle', {
      cell: CELL, seed: ctx.seed, modeA, modeB, viewForRun, roundTrips, linkedLayers: linked.linkedIds.length, alreadyOpen, lines: lines.length, selectedAfter, fails: fails.length,
    });
    if (roundTrips !== linked.linkedIds.length) fails.push(`S1 only ${roundTrips}/${linked.linkedIds.length} layers round-tripped`);
  } finally {
    dom.window.close();
  }
  return fails.length === 0
    ? { ok: true as const }
    : { ok: false as const, reason: 'split view or selection link broke on the product path', diff: fails.join(' | ') };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'ED5 split toggle on the product path: bridge ⇄ RightPanel/BrowserPane/link · view per board · layer ⇄ page element · refusals · leave gives the browser back',
  run: (ctx) => runDesignBrowserSplitToggleScene(ctx),
}];
