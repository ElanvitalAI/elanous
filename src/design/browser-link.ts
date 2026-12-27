// DESIGN-BROWSER-SPLIT-TOGGLE (ELANOUS-DESIGN.md §3 ED5) — the wire between the Design editor (the app page) and the desktop
// main that owns the Elanous browser. Plain text both ways, like the cells wire (apps/desktop/src/cell-host.ts):
//   page → main (a console line of the app page):  «elanous-design-browser <json>»
//       {"kind":"hello"}                          the editor shows a browser view and wants the link (main answers «ready»)
//       {"kind":"highlight","selector":S|null}    outline the page element S in the browser's shown tab (null = clear)
//       {"kind":"bye"}                            the editor left (view changed · route changed · unmounted): drop the link
//   main → page (window event `elanous:design-browser`, detail = JSON):
//       {"kind":"ready","browserOpen":B}          main accepted the link; B = the browser was already open when it said hello
//                                                 (so the editor can hand it back open · an older desktop never answers → «not connected»)
//       {"kind":"selected","selector":S,"dataEl":D|null,"url":U}   the person picked this element in the browser
//       {"kind":"gone"}                           main dropped the link (page reloaded · window closed)
// Everything crossing is validated on the receiving side: the selector comes from a web page (untrusted) in one direction
// and from the app page in the other; neither is ever run as script — main hands the selector to CDP DOM.querySelectorAll.
// Pure: no DOM, no Electron. The PWA bridge and the desktop link both import it.

export const DESIGN_BROWSER_LINE = 'elanous-design-browser ';
export const DESIGN_BROWSER_EVENT = 'elanous:design-browser';

/** Computed properties the canvas can write and subsequently inspect. */
export function isDesignComputedProperty(value: unknown): value is string {
  return typeof value === 'string' && ['background', 'color', 'border-radius', 'padding', 'font-family', 'font-weight', 'font-size'].includes(value);
}

const MAX_SELECTOR = 1000; // not-policy: same ceiling as the stored pick origin (design-model isPickOrigin)
const MAX_DATA_EL = 200; // not-policy: a data-el id is a short name
const MAX_URL = 2048; // not-policy: URL length ceiling

/** A selector that is safe to hand to DOM.querySelector: non-empty, bounded, no control chars, no rule/declaration braces. */
export function isSafeSelector(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= MAX_SELECTOR && !/[\u0000-\u001f\u007f{};]/u.test(v);
}

export type DesignPageToMain =
  | { readonly kind: 'refresh'; readonly id: number; readonly selector: string; readonly property: string; readonly url: string }
  | { readonly kind: 'preview'; readonly id: number; readonly selector: string | null; readonly properties: Record<string, string>; readonly url?: string }
  | { readonly kind: 'hello' }
  | { readonly kind: 'bye' }
  | { readonly kind: 'highlight'; readonly selector: string | null; readonly url?: string };

export type DesignMainToPage =
  | { readonly kind: 'refreshed'; readonly id: number; readonly value: string | null }
  | { readonly kind: 'previewed'; readonly id: number; readonly ok: boolean }
  | { readonly kind: 'ready'; readonly browserOpen: boolean; readonly stylePreview?: boolean }
  | { readonly kind: 'gone' }
  | { readonly kind: 'selected'; readonly selector: string; readonly dataEl: string | null; readonly url: string; readonly matches?: readonly string[] };

export function designPageLine(message: DesignPageToMain): string {
  return `${DESIGN_BROWSER_LINE}${JSON.stringify(message)}`;
}

/** One console line of the app page → a link message, or null (not ours · malformed · unsafe selector). */
export function parseDesignPageLine(line: string): DesignPageToMain | null {
  if (!line.startsWith(DESIGN_BROWSER_LINE)) return null;
  let v: unknown;
  try { v = JSON.parse(line.slice(DESIGN_BROWSER_LINE.length)); } catch { return null; }
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (r.kind === 'refresh' && Number.isSafeInteger(r.id) && isSafeSelector(r.selector) && isDesignComputedProperty(r.property) && isWebUrl(r.url)) return { kind: 'refresh', id: r.id as number, selector: r.selector, property: r.property, url: r.url };
  if (r.kind === 'preview' && Number.isSafeInteger(r.id)
    && r.properties && typeof r.properties === 'object'
    && !Array.isArray(r.properties) && Object.values(r.properties).every(v => typeof v === 'string')) {
    if (r.selector === null && Object.keys(r.properties).length === 0) return { kind: 'preview', id: r.id as number, selector: null, properties: {} };
    if (isSafeSelector(r.selector) && isWebUrl(r.url)) {
      return { kind: 'preview', id: r.id as number, selector: r.selector, properties: r.properties as Record<string, string>, url: r.url };
    }
  }
  if (r.kind === 'hello') return { kind: 'hello' };
  if (r.kind === 'bye') return { kind: 'bye' };
  if (r.kind === 'highlight') {
    if (r.selector === null) return { kind: 'highlight', selector: null };
    if (!isSafeSelector(r.selector) || (r.url !== undefined && !isWebUrl(r.url))) return null;
    return { kind: 'highlight', selector: r.selector, ...(typeof r.url === 'string' ? { url: r.url } : {}) };
  }
  return null;
}

/** Extract the integer `id` from a malformed `preview` console line so main can still reply `{ ok: false }`. */
export function parseDesignPreviewId(line: string): number | null {
  if (!line.startsWith(DESIGN_BROWSER_LINE)) return null;
  let v: unknown;
  try { v = JSON.parse(line.slice(DESIGN_BROWSER_LINE.length)); } catch { return null; }
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  return r.kind === 'preview' && Number.isSafeInteger(r.id) ? (r.id as number) : null;
}

const isWebUrl = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length > MAX_URL) return false;
  try { const u = new URL(v); return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'file:'; } catch { return false; }
};

/** The `detail` of an `elanous:design-browser` event → a message, or null. */
export function parseDesignMainDetail(detail: unknown): DesignMainToPage | null {
  if (!detail || typeof detail !== 'object') return null;
  const r = detail as Record<string, unknown>;
  if (r.kind === 'refreshed' && Number.isSafeInteger(r.id) && (r.value === null || (typeof r.value === 'string' && r.value.length <= 200))) return { kind: 'refreshed', id: r.id as number, value: r.value as string | null };
  if (r.kind === 'previewed' && Number.isSafeInteger(r.id) && typeof r.ok === 'boolean') return { kind: 'previewed', id: r.id as number, ok: r.ok };
  if (r.kind === 'ready') return { kind: 'ready', browserOpen: r.browserOpen === true, ...(r.stylePreview === true ? { stylePreview: true } : {}) };
  if (r.kind === 'gone') return { kind: 'gone' };
  if (r.kind === 'selected') {
    if (!isSafeSelector(r.selector) || !isWebUrl(r.url)) return null;
    const dataEl = r.dataEl;
    if (dataEl !== null && dataEl !== undefined && !(typeof dataEl === 'string' && dataEl.length > 0 && dataEl.length <= MAX_DATA_EL)) return null;
    const matches = Array.isArray(r.matches) ? r.matches.filter(isSafeSelector) : undefined;
    return { kind: 'selected', selector: r.selector, dataEl: typeof dataEl === 'string' ? dataEl : null, url: r.url, ...(matches && { matches }) };
  }
  return null;
}

/** The script main runs in the app page: the message travels as JSON data, never spliced into code. */
export function designMainScript(message: DesignMainToPage): string {
  return `window.dispatchEvent(new CustomEvent(${JSON.stringify(DESIGN_BROWSER_EVENT)}, { detail: ${JSON.stringify(message)} })); true`;
}
