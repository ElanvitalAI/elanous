// What the AI is told about the open drawing: its things without the long lines, what the person points at, and a picture only when there is one under the drawing.
import type { Lib } from '@/lib/design/excalidraw-package';
import type { DrawingThing } from '../../../../../src/design/docs/excalidraw-ops';
import type { Board } from './hand';
import { byAi } from './play';

const PICTURE_EDGE = 1280, PICTURE_QUALITY = 0.8; // not-policy: a button of a screenshot can still be read
export interface Seen {
  readonly elements: readonly DrawingThing[]; readonly chosen: readonly string[]; readonly last?: string;
  readonly view: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly picture?: { readonly mediaType: string; readonly base64: string; readonly at: Seen['view'] };
}

export async function seenNow(board: Board, lib: Lib, files: Record<string, unknown>): Promise<Seen> {
  const all = board.getSceneElementsIncludingDeleted().filter((one) => !one.isDeleted), state = board.getAppState();
  const elements = (all as unknown as DrawingThing[]).map((one) => {
    const { pressures: _pressures, ...rest } = one, points = one.points as readonly unknown[] | undefined;
    return (one.type === 'freedraw' && points && points.length > 2 ? { ...rest, points: [points[0], points.at(-1)] } : rest) as DrawingThing;
  });
  const own = (all as unknown as DrawingThing[]).filter((one) => !byAi(one) && one.type !== 'image');
  const last = own.length ? own.reduce((a, b) => (Number(b.updated) > Number(a.updated) ? b : a)).id : undefined, zoom = state.zoom.value;
  const seen = { elements, chosen: Object.entries(state.selectedElementIds).filter(([, on]) => on).map(([id]) => id), ...(last ? { last } : {}), view: { x: -state.scrollX, y: -state.scrollY, width: state.width / zoom, height: state.height / zoom } };
  if (!all.some((one) => one.type === 'image')) return seen;
  const pad = 0, [left, top, right, bottom] = lib.getCommonBounds(all);
  const canvas = await lib.exportToCanvas({ elements: all as never, files: files as never, appState: { exportBackground: true, viewBackgroundColor: '#ffffff' }, exportPadding: pad,
    getDimensions: (width: number, height: number) => { const scale = Math.min(1, PICTURE_EDGE / Math.max(width, height)); return { width: width * scale, height: height * scale, scale }; } }).catch(() => undefined);
  const base64 = canvas?.toDataURL('image/jpeg', PICTURE_QUALITY).split(',')[1];
  return base64 ? { ...seen, picture: { mediaType: 'image/jpeg', base64, at: { x: left, y: top, width: right - left, height: bottom - top } } } : seen;
}
