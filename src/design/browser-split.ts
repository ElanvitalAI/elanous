// DESIGN-BROWSER-SPLIT-TOGGLE (ELANOUS-DESIGN.md §3 ED5) — the Design × Browser view toggle and the two-way selection link.
//   · three views: canvas only · side by side · browser only — remembered per board (not per session)
//   · selection link: a Design layer ↔ the page element it stands for, through the board's source map
//     (a layer's `data-el` id, or the page selector it was picked from). When there is no link the person is told why.
// Pure: no DOM, no Electron. The PWA editor (DesignCanvasEditor.tsx) and the SimKit scene share this file.
import { findDesignLayer } from './layer-style-edit.js';
import { buildDesignSourceMap, type DesignBoard, type DesignLayer } from './design-model.js';

export type DesignSplitMode = 'canvas' | 'split' | 'browser';
export const DESIGN_SPLIT_MODES: readonly DesignSplitMode[] = ['canvas', 'split', 'browser'];
export const DEFAULT_SPLIT_MODE: DesignSplitMode = 'canvas';

export const isSplitMode = (v: unknown): v is DesignSplitMode => v === 'canvas' || v === 'split' || v === 'browser';

/** The storage the PWA gives (localStorage-shaped). Reads and writes may throw (private mode · quota) — never fatal. */
export interface SplitModeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const splitModeKey = (boardId: string): string => `elanous.design.split-mode.${boardId}`;

/** Remembered view of this board; anything unreadable or unknown falls back to «canvas only». */
export function loadSplitMode(storage: SplitModeStorage | null | undefined, boardId: string): DesignSplitMode {
  try {
    const raw = storage?.getItem(splitModeKey(boardId));
    return isSplitMode(raw) ? raw : DEFAULT_SPLIT_MODE;
  } catch { return DEFAULT_SPLIT_MODE; }
}

/** Remember the view. Returns false when the storage refused (the view still works for this session). */
export function saveSplitMode(storage: SplitModeStorage | null | undefined, boardId: string, mode: DesignSplitMode): boolean {
  if (!storage) return false;
  try { storage.setItem(splitModeKey(boardId), mode); return true; } catch { return false; }
}

export const SPLIT_MODE_SHOWS: Readonly<Record<DesignSplitMode, { readonly canvas: boolean; readonly browser: boolean }>> = {
  canvas: { canvas: true, browser: false },
  split: { canvas: true, browser: true },
  browser: { canvas: false, browser: true },
};

export type SelectionLinkCode = 'layer-not-found' | 'no-source-map' | 'layer-unlinked' | 'element-unmapped' | 'empty-element';

export interface SelectionLinkRefusal {
  readonly ok: false;
  readonly code: SelectionLinkCode;
  /** One line for the person. */
  readonly reason: string;
}

/** The page element a layer stands for, as a CSS selector the browser can highlight. */
export type LayerToBrowser =
  | { readonly ok: true; readonly selector: string; readonly via: 'data-el' | 'picked-from'; readonly url?: string }
  | SelectionLinkRefusal;

/** A page element the browser reports (a pick or a click): its selector and, when it has one, its `data-el` id. */
export interface BrowserElementRef {
  readonly selector?: string;
  readonly dataEl?: string | null;
  readonly matches?: readonly string[];
  readonly url?: string;
}

export type BrowserToLayer =
  | { readonly ok: true; readonly frameId: string; readonly layerId: string; readonly via: 'data-el' | 'picked-from' }
  | SelectionLinkRefusal;

const refuse = (code: SelectionLinkCode, reason: string): SelectionLinkRefusal => ({ ok: false, code, reason });

function walk(layers: readonly DesignLayer[], visit: (l: DesignLayer) => void): void {
  for (const l of layers) { visit(l); if (l.children) walk(l.children, visit); }
}

/** Does any layer of the board carry a link to the page (a `data-el` id or a picked-from selector)? */
export function boardHasSourceMap(board: DesignBoard): boolean {
  let linked = false;
  for (const f of board.frames) walk(f.layers, (l) => { if (l.dataEl || l.pickedFrom) linked = true; });
  return linked;
}

/** `[data-el="x"]` with the id quoted safely. */
export const dataElSelector = (id: string): string => `[data-el="${id.replace(/["\\]/gu, '\\$&')}"]`;

/** Layer → page element. Refused with a reason when the layer or the whole board has no link to the page. */
export function layerToBrowserElement(board: DesignBoard, frameId: string, layerId: string): LayerToBrowser {
  const frame = board.frames.find((f) => f.id === frameId);
  const layer = frame ? findDesignLayer(frame.layers, layerId) : null;
  if (!frame || !layer) return refuse('layer-not-found', `Layer ${layerId} is not in this frame`);
  if (layer.pickedFrom) return { ok: true, selector: layer.pickedFrom.selector, via: 'picked-from', url: layer.pickedFrom.url };
  if (layer.dataEl) return { ok: true, selector: dataElSelector(layer.dataEl), via: 'data-el' };
  if (!boardHasSourceMap(board)) {
    return refuse('no-source-map', 'Source map unavailable: no layer on this board has a data-el id or a picked page element');
  }
  return refuse('layer-unlinked', `«${layer.name}» has no page element linked (no data-el id, not picked from a page)`);
}

/** Page element → layer. A `data-el` id (through the board's source map) wins over a picked-from selector. */
export function browserElementToLayer(board: DesignBoard, element: BrowserElementRef): BrowserToLayer {
  const selector = element.selector?.trim() ?? '';
  const dataEl = element.dataEl?.trim() ?? '';
  if (!selector && !dataEl) return refuse('empty-element', 'The browser did not say which element is selected');
  if (!boardHasSourceMap(board)) {
    return refuse('no-source-map', 'Source map unavailable: no layer on this board has a data-el id or a picked page element');
  }
  if (dataEl) {
    const hit = buildDesignSourceMap(board)[dataEl];
    if (hit) return { ok: true, frameId: hit.frameId, layerId: hit.layerId, via: 'data-el' };
  }
  if (selector) {
    for (const f of board.frames) {
      let found: DesignLayer | null = null;
      walk(f.layers, (l) => {
        if (found || !l.pickedFrom || l.pickedFrom.selector !== selector) return;
        if (element.url && l.pickedFrom.url !== element.url) return;
        found = l;
      });
      if (found) return { ok: true, frameId: f.id, layerId: (found as DesignLayer).id, via: 'picked-from' };
    }
  }
  return refuse('element-unmapped', `No layer is linked to ${dataEl ? `data-el "${dataEl}"` : selector}`);
}

/**
 * The browser side of the split — what the editor needs from «the Elanous browser beside the canvas».
 * The desktop gives the real one (apps/pwa/src/lib/design/desktop-browser-bridge.ts); tests give fakes.
 */
export interface DesignBrowserBridge {
  refreshComputed?(selector: string, property: string, url: string): Promise<string | null>;
  preview?(selector: string | null, properties: Record<string, string>, url?: string): Promise<boolean>;
  /** Outline this page element in the browser (null = clear). A bridge that is not connected ignores it. */
  highlight(selector: string | null, url?: string): void;
  /** The person picked / clicked an element in the browser. Returns the unsubscribe. */
  onElementSelected(listener: (element: BrowserElementRef) => void): () => void;
  /**
   * The element the native browser view fills (the editor's browser column), or null when it is gone. The real bridge
   * opens the browser into that rect and gives it back on null. Optional: a fake has no native view.
   */
  mount?(slot: HTMLElement | null): void;
  /** Is the desktop main on the other end? Absent = always connected (a fake). */
  readonly connected?: boolean;
  onConnected?(listener: (connected: boolean) => void): () => void;
}
