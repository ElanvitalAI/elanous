import { type DesignBoard, type DesignLayer, type DesignBounds } from './design-model.js';
import { measureContrast, WCAG_NORMAL_TEXT_CONTRAST_RATIO } from '../theme/contrast.js';

export interface AxisResult<T> { value: T | null; measured: boolean }
export interface FrameCheckResult {
  frameId: string;
  contrast: AxisResult<number>;
  overflow: AxisResult<number>;
  touch: AxisResult<number>;
}

export function checkAxis<T>(measure: () => T): AxisResult<T> {
  try { return { value: measure(), measured: true }; }
  catch { return { value: null, measured: false }; }
}

export type BoundsResult = AxisResult<DesignBounds>;

// Nested boxes are parent-relative; browser-picked boxes are page-relative.
export function absoluteLayerBounds(board: DesignBoard, layerId: string): BoundsResult {
  let found: BoundsResult | undefined;
  let duplicate = false;
  let cyclic = false;
  const walk = (layers: readonly DesignLayer[], ancestors: readonly DesignLayer[], seen: Set<DesignLayer>) => {
    for (const layer of layers) {
      if (seen.has(layer)) { cyclic = true; continue; }
      const next = new Set(seen).add(layer);
      if (layer.id === layerId) {
        if (found) { duplicate = true; continue; }
        const b = layer.bounds;
        if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) { found = { value: null, measured: false }; continue; }
        let x = b.x, y = b.y;
        if (!layer.pickedFrom) {
          for (let i = ancestors.length - 1; i >= 0; i--) {
            const parent = ancestors[i]!;
            const p = parent.bounds;
            if (!p || ![p.x, p.y, p.width, p.height].every(Number.isFinite)) { found = { value: null, measured: false }; break; }
            x += p.x; y += p.y;
            if (parent.pickedFrom) break;
          }
        }
        if (!found) found = { value: { ...b, x, y }, measured: true };
      }
      walk(layer.children ?? [], [...ancestors, layer], next);
    }
  };
  for (const frame of board.frames) walk(frame.layers, [], new Set());
  return duplicate || cyclic ? { value: null, measured: false } : found ?? { value: null, measured: false };
}

// An unknown box is not an inside box.
export function layerOverflowsFrame(board: DesignBoard, layerId: string, frameId: string): boolean {
  const frame = board.frames.find(item => item.id === frameId);
  const b = absoluteLayerBounds(board, layerId).value;
  if (!frame || !b || ![frame.width, frame.height].every(Number.isFinite)) throw new Error('Missing bounds');
  return b.x < 0 || b.y < 0 || b.x + b.width > frame.width || b.y + b.height > frame.height;
}

/** Check only data present in the board, never infer a rendered layout. Values are warning counts. */
export function checkFrame(board: DesignBoard, frameId: string): FrameCheckResult {
  const frame = board.frames.find(item => item.id === frameId);
  const layers = (): DesignLayer[] => {
    if (!frame) throw new Error('Frame not found');
    const result: DesignLayer[] = [];
    const walk = (items: readonly DesignLayer[], seen: Set<DesignLayer>) => {
      for (const layer of items) {
        if (seen.has(layer)) throw new Error('Cyclic layers');
        result.push(layer);
        walk(layer.children ?? [], new Set(seen).add(layer));
      }
    };
    walk(frame.layers, new Set());
    return result;
  };
  const contrast = checkAxis(() => {
    let warnings = 0;
    const candidates = layers().filter(item => item.kind === 'text');
    if (!candidates.length) throw new Error('No text layers');
    for (const layer of candidates) {
      const foreground = board.themeTokens[layer.tokenRefs.foreground];
      const background = layer.style?.fill ?? board.themeTokens[layer.tokenRefs.fill];
      if (!foreground || !background) throw new Error('Missing colors');
      const ratio = measureContrast(foreground, background);
      if (ratio === null) throw new Error('Unsupported colors');
      if (ratio < WCAG_NORMAL_TEXT_CONTRAST_RATIO) warnings++;
    }
    return warnings;
  });
  const overflow = checkAxis(() => {
    if (!frame || !Number.isFinite(frame.width) || !Number.isFinite(frame.height)) throw new Error('Missing frame bounds');
    let warnings = 0;
    const candidates = layers();
    if (!candidates.length) throw new Error('No layers');
    for (const layer of candidates) {
      if (layerOverflowsFrame(board, layer.id, frameId)) warnings++;
    }
    return warnings;
  });
  const touch = checkAxis(() => {
    let warnings = 0;
    const candidates = layers().filter(item => item.kind === 'button' || item.kind === 'input');
    if (!candidates.length) throw new Error('No controls');
    for (const layer of candidates) {
      const b = layer.bounds;
      if (!b || ![b.width, b.height].every(Number.isFinite)) throw new Error('Missing bounds');
      if (b.width < 44 || b.height < 44) warnings++;
    }
    return warnings;
  });
  return { frameId, contrast, overflow, touch };
}
