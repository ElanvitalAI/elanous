import { visitLayerTree, type DesignBoard } from './design-model.js';

export type ScreenName = 'mac' | 'windows' | 'phone';
export interface ScreenMeasure { screen: ScreenName; ok: boolean; why?: string; viewport?: { width: number; height: number }; layers: Record<string, { x: number; y: number; width: number; height: number }> }
export interface ScreenPin { screen: ScreenName; dataEl: string; kind: 'moved' | 'missing' | 'outside' | 'size'; by: number }

/** Compare CSS-pixel boxes against the saved frame, in a stable order. */
export function comparePins(board: DesignBoard, frameId: string, measures: readonly ScreenMeasure[], tolerancePx: number): { pins: ScreenPin[]; notMeasured: ScreenName[] } {
  const frame = board.frames.find(f => f.id === frameId);
  if (!frame) throw new Error(`Unknown frame: ${frameId}`);
  if (!Number.isFinite(tolerancePx) || tolerancePx < 0) throw new Error('Invalid tolerance');
  const layers: { dataEl: string; bounds: NonNullable<typeof frame.layers[number]['bounds']> }[] = [];
  let unavailable = false;
  const names = new Set<string>();
  visitLayerTree(frame.layers, layer => {
    if (!layer.dataEl) return;
    if (!layer.bounds || names.has(layer.dataEl)) { unavailable = true; return; }
    names.add(layer.dataEl);
    layers.push({ dataEl: layer.dataEl, bounds: layer.bounds });
  });
  if (unavailable) return { pins: [], notMeasured: ['mac', 'windows', 'phone'] };
  layers.sort((a, b) => a.dataEl.localeCompare(b.dataEl, 'en'));
  const pins: ScreenPin[] = [];
  const notMeasured: ScreenName[] = [];
  for (const screen of ['mac', 'windows', 'phone'] as const) {
    const matches = measures.filter(m => m.screen === screen);
    const measure = matches[0];
    if (matches.length !== 1 || !measure?.ok || !measure.layers || Object.values(measure.layers).some(box => !box || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || box.width < 0 || box.height < 0)) {
      notMeasured.push(screen); continue;
    }
    const width = measure.viewport?.width ?? (screen === 'phone' ? 390 : frame.width);
    const height = measure.viewport?.height ?? (screen === 'phone' ? 844 : frame.height);
    for (const { dataEl, bounds } of layers) {
      const box = Object.hasOwn(measure.layers, dataEl) ? measure.layers[dataEl] : undefined;
      if (!box) { pins.push({ screen, dataEl, kind: 'missing', by: 0 }); continue; }
      const moved = Math.max(Math.abs(box.x - bounds.x), Math.abs(box.y - bounds.y));
      const size = Math.max(Math.abs(box.width - bounds.width), Math.abs(box.height - bounds.height));
      const outside = Math.max(0, -box.x, -box.y, box.x + box.width - width, box.y + box.height - height);
      if (moved > tolerancePx) pins.push({ screen, dataEl, kind: 'moved', by: moved });
      if (size > tolerancePx) pins.push({ screen, dataEl, kind: 'size', by: size });
      if (outside > tolerancePx) pins.push({ screen, dataEl, kind: 'outside', by: outside });
    }
  }
  return { pins, notMeasured };
}
