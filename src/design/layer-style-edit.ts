// ED2 canvas editor — pure layer-property edits over design-model (ELANOUS-DESIGN.md §3 ED2).
// One place parses panel input, refuses bad values with a one-line reason, applies the edit, and resolves what the
// preview draws. The PWA editor, the design store's `edit-layer-style` mutation and the SimKit scene all call this.
// Browser-safe: no node imports.

import {
  DESIGN_HEX_RE,
  DESIGN_LAYER_TEXT_MAX,
  type DesignBoard,
  type DesignLayer,
  type DesignLayerStyle,
} from './design-model';

export type LayerStyleProp = 'fill' | 'color' | 'radius' | 'padding' | 'font' | 'variant' | 'text';

export type LayerStyleEdit =
  | { readonly prop: 'fill'; readonly token: string }
  | { readonly prop: 'fill'; readonly hex: string }
  | { readonly prop: 'color'; readonly hex: string }
  | { readonly prop: 'radius'; readonly value: number }
  | { readonly prop: 'padding'; readonly value: readonly [number, number] }
  | { readonly prop: 'font'; readonly value: string }
  | { readonly prop: 'variant'; readonly value: string }
  | { readonly prop: 'text'; readonly value: string };

export type LayerStyleRefusalCode =
  | 'not-hex'
  | 'unknown-token'
  | 'negative'
  | 'not-number'
  | 'bad-padding'
  | 'bad-text'
  | 'no-layer';

export type LayerStyleResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: LayerStyleRefusalCode; readonly reason: string };

const refuse = (code: LayerStyleRefusalCode, reason: string): { ok: false; code: LayerStyleRefusalCode; reason: string } =>
  ({ ok: false, code, reason });

const TEXT_MAX = 120; // not-policy: layer style text schema length limit
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/u;

function parsePx(text: string, label: string): LayerStyleResult<number> {
  const t = text.trim();
  if (!NUMBER_RE.test(t)) return refuse('not-number', `${label}: 숫자가 아닙니다 (${t || '빈 값'})`);
  const n = Number(t);
  if (n < 0) return refuse('negative', `${label}: 음수는 쓸 수 없습니다 (${t})`);
  return { ok: true, value: n };
}

/**
 * Parse one property-panel input into an edit. Fill: a token name (`--accent`) or an explicit HEX override
 * (`#4579F2`, only when `explicitHex` is set). Padding: "16 · 24" / "16 24" / "16" (= both).
 */
export function parseLayerStyleInput(
  board: DesignBoard,
  prop: LayerStyleProp,
  text: string,
  opts: { readonly explicitHex?: boolean } = {},
): LayerStyleResult<LayerStyleEdit> {
  const t = text.trim();
  switch (prop) {
    case 'fill': {
      if (opts.explicitHex) {
        if (!DESIGN_HEX_RE.test(t)) return refuse('not-hex', `채우기: HEX 색이 아닙니다 (${t || '빈 값'})`);
        return { ok: true, value: { prop: 'fill', hex: t.toUpperCase() } };
      }
      // Any key of the board's own themeTokens is a token (`--accent` CSS names and `color.accent` paths alike) —
      // the same rule validateDesignBoard's requireDefinedRefs uses.
      if (!Object.hasOwn(board.themeTokens, t) || !board.themeTokens[t]) return refuse('unknown-token', `채우기: 테마에 없는 토큰입니다 (${t || '빈 값'})`);
      return { ok: true, value: { prop: 'fill', token: t } };
    }
    case 'color':
      if (!DESIGN_HEX_RE.test(t)) return refuse('not-hex', `글자색: HEX 색이 아닙니다 (${t || '빈 값'})`);
      return { ok: true, value: { prop: 'color', hex: t.toUpperCase() } };
    case 'radius': {
      const r = parsePx(t, '모서리');
      return r.ok ? { ok: true, value: { prop: 'radius', value: r.value } } : r;
    }
    case 'padding': {
      const parts = t.split(/\s*[·,/]\s*|\s+/u).filter((p) => p.length > 0);
      if (parts.length < 1 || parts.length > 2) return refuse('bad-padding', `패딩: «세로 · 가로» 두 수로 적습니다 (${t || '빈 값'})`);
      const v = parsePx(parts[0]!, '패딩');
      if (!v.ok) return v;
      const h = parts.length === 2 ? parsePx(parts[1]!, '패딩') : v;
      if (!h.ok) return h;
      return { ok: true, value: { prop: 'padding', value: [v.value, h.value] } };
    }
    case 'text':
      return text.length <= DESIGN_LAYER_TEXT_MAX ? { ok: true, value: { prop: 'text', value: text } } : refuse('bad-text', `Text must be at most ${DESIGN_LAYER_TEXT_MAX} characters`);
    case 'font':
    case 'variant': {
      const label = prop === 'font' ? '글꼴' : '변형';
      if (t.length === 0 || t.length > TEXT_MAX || /[{};<>\\]/u.test(t)) return refuse('bad-text', `${label}: 쓸 수 없는 값입니다`);
      return { ok: true, value: prop === 'font' ? { prop: 'font', value: t } : { prop: 'variant', value: t } };
    }
  }
}

function validateEdit(board: DesignBoard, edit: LayerStyleEdit): LayerStyleResult<LayerStyleEdit> {
  switch (edit.prop) {
    case 'fill':
      if ('hex' in edit) return DESIGN_HEX_RE.test(edit.hex) ? { ok: true, value: edit } : refuse('not-hex', `채우기: HEX 색이 아닙니다 (${edit.hex})`);
      return Object.hasOwn(board.themeTokens, edit.token) && board.themeTokens[edit.token] ? { ok: true, value: edit } : refuse('unknown-token', `채우기: 테마에 없는 토큰입니다 (${edit.token})`);
    case 'color':
      return DESIGN_HEX_RE.test(edit.hex) ? { ok: true, value: edit } : refuse('not-hex', `글자색: HEX 색이 아닙니다 (${edit.hex})`);
    case 'radius':
      if (typeof edit.value !== 'number' || !Number.isFinite(edit.value)) return refuse('not-number', '모서리: 숫자가 아닙니다');
      return edit.value < 0 ? refuse('negative', `모서리: 음수는 쓸 수 없습니다 (${edit.value})`) : { ok: true, value: edit };
    case 'padding': {
      if (!Array.isArray(edit.value) || edit.value.length !== 2) return refuse('bad-padding', '패딩: «세로 · 가로» 두 수로 적습니다');
      for (const n of edit.value) {
        if (typeof n !== 'number' || !Number.isFinite(n)) return refuse('not-number', '패딩: 숫자가 아닙니다');
        if (n < 0) return refuse('negative', `패딩: 음수는 쓸 수 없습니다 (${n})`);
      }
      return { ok: true, value: edit };
    }
    case 'text':
      return typeof edit.value === 'string' && edit.value.length <= DESIGN_LAYER_TEXT_MAX ? { ok: true, value: edit } : refuse('bad-text', `Text must be at most ${DESIGN_LAYER_TEXT_MAX} characters`);
    case 'font':
    case 'variant':
      return typeof edit.value === 'string' && edit.value.trim().length > 0 && edit.value.length <= TEXT_MAX && !/[{};<>\\]/u.test(edit.value)
        ? { ok: true, value: edit }
        : refuse('bad-text', `${edit.prop === 'font' ? '글꼴' : '변형'}: 쓸 수 없는 값입니다`);
  }
}

function patchLayer(layer: DesignLayer, edit: LayerStyleEdit): DesignLayer {
  if (edit.prop === 'text') return { ...layer, text: edit.value };
  const style: { -readonly [K in keyof DesignLayerStyle]: DesignLayerStyle[K] } = { ...(layer.style ?? {}) };
  let tokenRefs = layer.tokenRefs;
  switch (edit.prop) {
    case 'fill':
      if ('hex' in edit) style.fill = edit.hex;
      else { tokenRefs = { ...layer.tokenRefs, fill: edit.token }; delete style.fill; }
      break;
    case 'color': style.color = edit.hex; break;
    case 'radius': style.radius = edit.value; break;
    case 'padding': style.padding = [edit.value[0], edit.value[1]]; break;
    case 'font': style.font = edit.value.trim(); break;
    case 'variant': style.variant = edit.value.trim(); break;
  }
  const { style: _old, ...rest } = layer;
  return { ...rest, tokenRefs, ...(Object.keys(style).length > 0 ? { style } : {}) };
}

function mapLayers(layers: readonly DesignLayer[], layerId: string, fn: (l: DesignLayer) => DesignLayer): { layers: DesignLayer[]; hit: boolean } {
  let hit = false;
  const next = layers.map((layer) => {
    if (layer.id === layerId) { hit = true; return fn(layer); }
    if (layer.children?.length) {
      const inner = mapLayers(layer.children, layerId, fn);
      if (inner.hit) { hit = true; return { ...layer, children: inner.layers }; }
    }
    return layer;
  });
  return { layers: next, hit };
}

/** Apply one validated edit to one layer of one frame. Refuses (no change) with a one-line reason on bad input. */
export function applyLayerStyleEdit(
  board: DesignBoard,
  frameId: string,
  layerId: string,
  edit: LayerStyleEdit,
  updatedAt: string = board.updatedAt,
): LayerStyleResult<DesignBoard> {
  const checked = validateEdit(board, edit);
  if (!checked.ok) return checked;
  const frame = board.frames.find((f) => f.id === frameId);
  if (!frame) return refuse('no-layer', `프레임이 없습니다 (${frameId})`);
  const mapped = mapLayers(frame.layers, layerId, (l) => patchLayer(l, edit));
  if (!mapped.hit) return refuse('no-layer', `레이어가 없습니다 (${layerId})`);
  return {
    ok: true,
    value: {
      ...board,
      frames: board.frames.map((f) => (f.id === frameId ? { ...f, layers: mapped.layers } : f)),
      updatedAt,
    },
  };
}

export function findDesignLayer(layers: readonly DesignLayer[], layerId: string): DesignLayer | null {
  for (const layer of layers) {
    if (layer.id === layerId) return layer;
    const inner = layer.children?.length ? findDesignLayer(layer.children, layerId) : null;
    if (inner) return inner;
  }
  return null;
}

export interface LayerVisual {
  readonly fill: string | null;
  readonly fillSource: 'hex' | 'token' | 'none';
  readonly fillToken: string | null;
  readonly radius: number | null;
  readonly padding: readonly [number, number] | null;
  readonly fontFamily: string | null;
  readonly fontWeight: number | null;
  readonly fontSize: number | null;
  readonly variant: string | null;
}

const WEIGHTS: Readonly<Record<string, number>> = {
  thin: 100, extralight: 200, light: 300, regular: 400, normal: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900,
};

/** "Pretendard SemiBold 14" → family Pretendard · weight 600 · size 14. Unknown words stay in the family. */
export function parseFontShorthand(font: string): { family: string | null; weight: number | null; size: number | null } {
  const words = font.trim().split(/\s+/u).filter(Boolean);
  let size: number | null = null;
  let weight: number | null = null;
  if (words.length > 0 && NUMBER_RE.test(words[words.length - 1]!)) size = Number(words.pop());
  if (words.length > 1) {
    const w = WEIGHTS[words[words.length - 1]!.toLowerCase()];
    if (w !== undefined) { weight = w; words.pop(); }
  }
  return { family: words.length > 0 ? words.join(' ') : null, weight, size };
}

/** What the preview draws for a layer: raw HEX override wins, else the fill token's theme value. */
export function resolveLayerVisual(board: DesignBoard, layer: DesignLayer): LayerVisual {
  const token = layer.tokenRefs.fill ?? null;
  const tokenValue = token ? board.themeTokens[token] ?? null : null;
  const hex = layer.style?.fill ?? null;
  const font = layer.style?.font ? parseFontShorthand(layer.style.font) : { family: null, weight: null, size: null };
  return {
    fill: hex ?? tokenValue,
    fillSource: hex ? 'hex' : tokenValue ? 'token' : 'none',
    fillToken: token,
    radius: layer.style?.radius ?? null,
    padding: layer.style?.padding ?? null,
    fontFamily: font.family,
    fontWeight: font.weight,
    fontSize: font.size,
    variant: layer.style?.variant ?? null,
  };
}

/** POST-LAND-CORE-45971: what a text · button · component layer shows on the canvas — its `text`, or its name when the board was
 *  saved before `text` existed (none on file). An explicit empty text stays empty. */
export function layerDisplayText(layer: Pick<DesignLayer, 'name' | 'text'>): string { return layer.text ?? layer.name; }
/** The layer kinds whose canvas body is their text (PreviewLayer). */
const SHOWS_TEXT: ReadonlySet<DesignLayer['kind']> = new Set(['text', 'button', 'component']);

/** Text colour when a layer names no `foreground` token (the canvas frame's text-neutral-900). */
export const DESIGN_PREVIEW_TEXT_COLOR = '#171717';

/** DESIGN-EXPORT-PNG-HTML: what one layer paints — the ONE paint contract the canvas preview (PWA PreviewLayer) and the frame
 *  export (renderDesignFrameSvg) both draw from. Text is single-line in both (the export cannot wrap like a browser). */
export interface LayerPaint {
  readonly fill: string | null;
  readonly color: string;
  readonly radius: number | null;
  readonly padding: readonly [number, number] | null;
  readonly fontFamily: string;
  readonly fontWeight: number;
  readonly fontSize: number;
  readonly lineHeight: number;
  /** The body text (text · button · component without children), else null. */
  readonly text: string | null;
  readonly singleLine: true;
}

/** The theme's own page: what a frame is drawn on, and the text color of a layer that names none. */
export function framePaint(board: Pick<DesignBoard, 'themeTokens'>): { readonly background: string; readonly color: string } {
  return { background: board.themeTokens['--bg'] ?? '#ffffff', color: board.themeTokens['--fg'] ?? DESIGN_PREVIEW_TEXT_COLOR };
}

/** The system's font first, Pretendard for the Korean letters it does not have. */
function themeFont(board: DesignBoard): string {
  const font = board.themeTokens['--font-body'];
  if (!font) return 'sans-serif';
  const names = font.split(',').map((name) => name.trim());
  return [...names.slice(0, -1), '"Pretendard Variable"', 'Pretendard', names.at(-1)!].join(', ');
}

function themeRadius(board: DesignBoard, kind: DesignLayer['kind']): number | null {
  const px = /^(\d+(?:\.\d+)?)px$/.exec(board.themeTokens['--radius-md'] ?? '')?.[1];
  return kind === 'text' || px === undefined ? null : Number(px);
}

export function layerPaint(board: DesignBoard, layer: DesignLayer): LayerPaint {
  const v = resolveLayerVisual(board, layer);
  const fontSize = v.fontSize ?? 16;
  return {
    fill: v.fill, color: layer.style?.color ?? board.themeTokens[layer.tokenRefs.foreground ?? ''] ?? framePaint(board).color,
    radius: v.radius ?? themeRadius(board, layer.kind), padding: v.padding, fontFamily: v.fontFamily ?? themeFont(board),
    fontWeight: v.fontWeight ?? (layer.kind === 'button' ? 500 : 400), fontSize, lineHeight: layer.style?.lineHeight ?? Math.round(fontSize * 1.5),
    text: !layer.children?.length && SHOWS_TEXT.has(layer.kind) ? layerDisplayText(layer) : null,
    singleLine: true,
  };
}

/** DESIGN-EXPORT-PNG-HTML: how one layer lays out its box — the ONE layout contract the canvas preview (PWA PreviewLayer) and the
 *  frame export (SVG) both follow. A container, or any layer that has children, is a column (children stacked at full width ·
 *  12px gap for a container, 0 otherwise); a text body is one line clipped to its box. */
export interface LayerLayout {
  readonly column: boolean;
  readonly gap: number;
  /** [vertical, horizontal] px — the layer's own padding, else the kind's default. */
  readonly padding: readonly [number, number];
  /** Fixed box height (an input without children), else null = from content. */
  readonly height: number | null;
  /** The body text is clipped to the layer box (preview overflow:hidden · export clipPath). */
  readonly clip: boolean;
}

const LAYOUT_PAD: Readonly<Record<DesignLayer['kind'], number>> = { container: 16, button: 12, input: 0, text: 4, image: 4, component: 4 };
const INPUT_HEIGHT = 48; // not-policy: the canvas input box height (h-12)
const CONTAINER_GAP = 12; // not-policy: the canvas container column gap (gap-3)

export function layerLayout(layer: DesignLayer): LayerLayout {
  const hasChildren = !!layer.children?.length;
  const column = layer.kind === 'container' || hasChildren;
  const pad = LAYOUT_PAD[layer.kind];
  return {
    column,
    gap: layer.kind === 'container' ? CONTAINER_GAP : 0,
    padding: layer.style?.padding ?? [pad, pad],
    height: layer.kind === 'input' && !hasChildren ? INPUT_HEIGHT : null,
    clip: !hasChildren && SHOWS_TEXT.has(layer.kind),
  };
}

/** The text a property-panel field shows for a layer (inverse of parseLayerStyleInput). */
export function layerStyleFieldText(board: DesignBoard, layer: DesignLayer, prop: LayerStyleProp): string {
  switch (prop) {
    case 'fill': return layer.style?.fill ?? layer.tokenRefs.fill ?? '';
    case 'color': return layer.style?.color ?? '';
    case 'radius': return layer.style?.radius !== undefined ? String(layer.style.radius) : '';
    case 'padding': return layer.style?.padding ? `${layer.style.padding[0]} · ${layer.style.padding[1]}` : '';
    case 'font': return layer.style?.font ?? '';
    case 'variant': return layer.style?.variant ?? '';
    // POST-LAND-CORE-45971 r2: the field shows what the canvas shows — the name of an old layer (no text on file) — so clearing it to ''
    // is a change (explicit empty text · saved · reopened as '') and leaving it untouched keeps «none on file»
    case 'text': return layer.text ?? (SHOWS_TEXT.has(layer.kind) ? layer.name : '');
  }
}

export interface LatestWinsSaver<B> {
  /** Note a local edit (a save answer that predates it must not overwrite local state). */
  noteEdit(): void;
  /** Ask to save this board. Saves run one at a time; while one is in flight only the newest pending board is kept. */
  request(board: B): void;
  readonly inFlight: boolean;
}

/**
 * Last edit wins: saves are serialized so the store sees boards in edit order, older pending boards are dropped,
 * and a save answer is handed to `onAccepted` only when nothing newer was edited or queued meanwhile.
 */
export function createLatestWinsSaver<B>(
  save: (board: B) => Promise<B | void> | B | void,
  handlers: {
    readonly onAccepted?: (saved: B) => void;
    /** A newer unsaved edit exists: retain its contents while incorporating save metadata. */
    readonly onSuperseded?: (saved: B) => void;
    readonly rebasePending?: (pending: B, saved: B) => B;
    readonly onError?: (error: unknown) => void;
    readonly onIdle?: () => void;
  } = {},
): LatestWinsSaver<B> {
  let editSeq = 0;
  let inFlight = false;
  let pending: { board: B } | null = null;

  const run = (board: B): void => {
    inFlight = true;
    const editAtStart = editSeq;
    Promise.resolve()
      .then(() => save(board))
      .then(
        (saved) => {
          if (pending && saved !== undefined && handlers.rebasePending) {
            pending = { board: handlers.rebasePending(pending.board, saved) };
          }
          if (!pending && editSeq === editAtStart) handlers.onAccepted?.(saved ?? board);
          else if (!pending && saved !== undefined) handlers.onSuperseded?.(saved);
        },
        (error: unknown) => { handlers.onError?.(error); },
      )
      .finally(() => {
        inFlight = false;
        const next = pending;
        pending = null;
        if (next) run(next.board);
        else handlers.onIdle?.();
      });
  };

  return {
    noteEdit() { editSeq += 1; },
    request(board: B) {
      if (inFlight) { pending = { board }; return; }
      run(board);
    },
    get inFlight() { return inFlight; },
  };
}
