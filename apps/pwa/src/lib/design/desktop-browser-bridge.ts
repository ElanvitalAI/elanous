// DESIGN-BROWSER-SPLIT-TOGGLE (ELANOUS-DESIGN.md §3 ED5) — the Design editor's real browser bridge: the Elanous desktop's
// native browser view, mounted into the editor's browser column.
//   mount(slot)    → the cells wire (apps/desktop/src/cell-host.ts): «hello», the slot's rect, «open browser». The desktop
//                    places the native view at that rect and follows it (resize · scroll). mount(null) gives it back.
//   highlight / onElementSelected → the Design link (src/design/browser-link.ts): selector out, picked element in.
// Not in the desktop app (a plain browser tab · an older desktop that never answers «hello»): `connected` stays false, the
// lines are harmless console output and the editor says the browser is not connected. Never throws into the editor.
import type { BrowserElementRef, DesignBrowserBridge } from '../../../../../src/design/browser-split';
import {
  DESIGN_BROWSER_EVENT, designPageLine, isDesignComputedProperty, isSafeSelector, parseDesignMainDetail, type DesignPageToMain,
} from '../../../../../src/design/browser-link';
import { browserOpenConsoleLines } from '../../../../../src/maturity/desktop-browser-rail';

/** What the bridge needs of the page — the real window, or a test's. */
export interface BridgeEnv {
  addEventListener(type: string, listener: (event: { detail?: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { detail?: unknown }) => void): void;
  /** The console line to the desktop main (apps/desktop reads the app page's console). */
  say(line: string): void;
  /** Called when the slot may have moved (resize · scroll · layout). Returns the stop function. */
  watchRect(slot: HTMLElement, onChange: () => void): () => void;
}

export interface DesktopBrowserBridge extends DesignBrowserBridge {
  readonly connected: boolean;
  dispose(): void;
}

export function browserWindowEnv(): BridgeEnv {
  return {
    addEventListener: (t, l) => window.addEventListener(t, l as EventListener),
    removeEventListener: (t, l) => window.removeEventListener(t, l as EventListener),
    // eslint-disable-next-line no-console -- the console is the wire to the desktop main process
    say: (line) => console.info(line),
    watchRect: (slot, onChange) => {
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(onChange) : null;
      ro?.observe(slot);
      window.addEventListener('resize', onChange);
      window.addEventListener('scroll', onChange, true);
      return () => { ro?.disconnect(); window.removeEventListener('resize', onChange); window.removeEventListener('scroll', onChange, true); };
    },
  };
}

type Rect = { x: number; y: number; width: number; height: number };

const DEFAULT_PREVIEW_TIMEOUT_MS = 5000;

export function createDesktopBrowserBridge(
  env: BridgeEnv = browserWindowEnv(),
  options?: { readonly previewTimeoutMs?: number },
): DesktopBrowserBridge {
  let connected = false;
  let stylePreview = false;
  let previewId = 0;
  let refreshId = 0;
  let pendingRefresh: ((value: string | null) => void) | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const settleRefresh = (value: string | null) => {
    if (refreshTimer !== undefined) { clearTimeout(refreshTimer); refreshTimer = undefined; }
    const resolve = pendingRefresh; pendingRefresh = undefined; resolve?.(value);
  };
  let pendingPreview: ((ok: boolean) => void) | undefined;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  const previewTimeoutMs = options?.previewTimeoutMs ?? DEFAULT_PREVIEW_TIMEOUT_MS;
  const connectedListeners = new Set<(c: boolean) => void>();
  const selectedListeners = new Set<(e: BrowserElementRef) => void>();
  let slot: HTMLElement | null = null;
  let stopWatch: (() => void) | null = null;
  let sentRect = '';
  let lastHighlight: string | undefined;
  /** The native browser's state as main last reported it (elanous:cells-native). */
  let native: { open: boolean; opensSide: boolean; inCell: boolean } = { open: false, opensSide: false, inCell: false };
  /** Was the browser already open when the editor took it? Then it is handed back open, in the side place. */
  let wasOpen = false;

  const settlePreview = (ok: boolean) => {
    if (pendingTimer !== undefined) { clearTimeout(pendingTimer); pendingTimer = undefined; }
    const resolve = pendingPreview;
    pendingPreview = undefined;
    resolve?.(ok);
  };

  const setConnected = (next: boolean) => {
    if (connected === next) return;
    connected = next;
    if (!next) { settlePreview(false); settleRefresh(null); }
    for (const l of [...connectedListeners]) l(next);
  };
  const link = (m: DesignPageToMain) => env.say(designPageLine(m));

  const onMain = (event: { detail?: unknown }) => {
    const m = parseDesignMainDetail(event.detail);
    if (!m) return;
    if (m.kind === 'refreshed') { if (m.id === refreshId) settleRefresh(m.value); return; }
    if (m.kind === 'previewed') { if (m.id === previewId) settlePreview(m.ok); return; }
    if (m.kind === 'ready') { stylePreview = m.stylePreview === true; wasOpen = m.browserOpen; setConnected(true); lastHighlight = undefined; return; }
    if (m.kind === 'gone') { setConnected(false); return; }
    for (const l of [...selectedListeners]) l({ selector: m.selector, dataEl: m.dataEl, url: m.url, ...(m.matches && { matches: m.matches }) });
  };
  const onNative = (event: { detail?: unknown }) => {
    const d = event.detail as { browser?: { open?: unknown; poppedOut?: unknown }; opensSide?: unknown } | null | undefined;
    if (!d || typeof d !== 'object') return;
    native = { open: d.browser?.open === true, opensSide: d.opensSide === true, inCell: d.browser?.open === true && d.browser?.poppedOut !== true };
  };
  env.addEventListener(DESIGN_BROWSER_EVENT, onMain);
  env.addEventListener('elanous:cells-native', onNative);

  const rectOf = (el: HTMLElement): Rect | null => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
  };
  const sendRect = (rect: Rect | null) => {
    const text = JSON.stringify({ browser: rect, files: null });
    if (text === sentRect) return;
    sentRect = text;
    env.say(`elanous-cells rects ${text}`);
  };

  const attach = (el: HTMLElement) => {
    slot = el;
    wasOpen = false; // main's «ready» says whether the person already had the browser open
    sentRect = '';
    env.say('elanous-cells hello');
    link({ kind: 'hello' });
    sendRect(rectOf(el));
    for (const line of browserOpenConsoleLines(true)) env.say(line);
    stopWatch = env.watchRect(el, () => { if (slot === el) sendRect(rectOf(el)); });
  };

  const detach = () => {
    if (!slot) return;
    stopWatch?.();
    stopWatch = null;
    slot = null;
    if (connected) link({ kind: 'bye' });
    sendRect(null);
    // Give the browser back the way it was: closed if the editor opened it, else in the side place.
    if (wasOpen) { for (const line of browserOpenConsoleLines(true, 'side', { opensSide: native.opensSide, browserInCell: true })) env.say(line); }
    else env.say('elanous-cells close browser');
    lastHighlight = undefined;
    setConnected(false);
  };

  return {
    get connected() { return connected; },
    onConnected(listener) { connectedListeners.add(listener); return () => { connectedListeners.delete(listener); }; },
    onElementSelected(listener) { selectedListeners.add(listener); return () => { selectedListeners.delete(listener); }; },
    mount(next) {
      if (next === slot) return;
      if (slot) detach();
      if (next) attach(next);
    },
    refreshComputed(selector, property, url) {
      settleRefresh(null);
      if (!connected || !slot || !selector || !url || !isDesignComputedProperty(property)) return Promise.resolve(null);
      return new Promise(resolve => {
        const id = ++refreshId;
        pendingRefresh = resolve;
        refreshTimer = setTimeout(() => { if (refreshId === id) settleRefresh(null); }, 10000); // a preview that never answers must not hold the panel
        link({ kind: 'refresh', id, selector, property, url });
      });
    },
    preview(selector, properties, url) {
      settlePreview(false);
      if (!connected || !slot || !stylePreview) return Promise.resolve(false);
      if (selector === null ? Object.keys(properties).length !== 0 : (!isSafeSelector(selector) || !url)) return Promise.resolve(false);
      return new Promise(resolve => {
        const id = ++previewId;
        pendingPreview = resolve;
        pendingTimer = setTimeout(() => {
          if (previewId === id) settlePreview(false);
        }, previewTimeoutMs);
        link(selector === null ? { kind: 'preview', id, selector: null, properties: {} } : { kind: 'preview', id, selector, properties, url: url! });
      });
    },
    highlight(selector, url) {
      const key = JSON.stringify([selector, url]);
      if (!connected || !slot || key === lastHighlight) return;
      lastHighlight = key;
      link({ kind: 'highlight', selector, ...(url ? { url } : {}) });
    },
    dispose() {
      settleRefresh(null);
      settlePreview(false);
      detach();
      env.removeEventListener(DESIGN_BROWSER_EVENT, onMain);
      env.removeEventListener('elanous:cells-native', onNative);
      connectedListeners.clear();
      selectedListeners.clear();
    },
  };
}
