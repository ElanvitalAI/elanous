/** DESIGN-LOGO-ON-A-PHOTO — the service makes the finished picture of every layer whose surface, size or way of lying changed, always from its original. */
import { debug } from '../../debug/log.js';
import type { DesignBoard, DesignLayer } from '../design-model.js';
import { finished, isOld, laidOf, originalOf, photoUnder, withFinished } from './laid.js';
import { smaller } from './on-surface.js';

const MOST_POINTS = 40_000_000; // not-policy: a picture of a phone camera
const SIDE_MOST = 1600; // not-policy: the longest side a picture of a board has
interface Store { redraw(id: string, next: (board: DesignBoard) => DesignBoard): DesignBoard }

async function picture(layer: DesignLayer, photo: { x: number; y: number; w: number; h: number }): Promise<string> {
  const loaded = await import('sharp'), sharp = (loaded.default ?? loaded) as typeof import('sharp');
  const original = originalOf(layer.imageData!), { data, info } = await sharp(Buffer.from(original.slice(original.indexOf(',') + 1), 'base64'), { limitInputPixels: MOST_POINTS }).ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const at = layer.at!, size = { w: info.width, h: info.height }, made = finished(size, smaller({ ...size, data }), laidOf(layer)!, at, photo, Math.min(2, SIDE_MOST / Math.max(at.w, at.h))); // not-policy: twice as sharp as its place
  const png = await sharp(made.data, { raw: { width: made.w, height: made.h, channels: 4 } }).png().toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** The board with every finished picture made for how it lies now. Never a step of its own to undo. */
export async function freshLaid(store: Store, board: DesignBoard): Promise<DesignBoard> {
  const old: { readonly layer: DesignLayer; readonly photo: ReturnType<typeof photoUnder> }[] = [];
  const look = (list: readonly DesignLayer[], frame: { readonly width: number; readonly height: number }): void => list.forEach((l, i) => {
    const laid = laidOf(l);
    if (laid && l.at && isOld(l, laid)) old.push({ layer: l, photo: photoUnder(list, i, frame) });
    if (l.children) look(l.children, frame);
  });
  for (const f of board.frames) look(f.layers, f);
  if (!old.length) return board;
  const made = new Map<string, { readonly was: string; readonly imageSrc: string }>();
  for (const { layer, photo } of old) {
    try { made.set(layer.id, { was: layer.imageData!, imageSrc: await picture(layer, photo) }); }
    catch (error) { debug.log('design.laid', 'not-made', { board: board.id, layer: layer.id, error: String(error) }, { level: 'warn' }); }
  }
  if (!made.size) return board;
  const put = (list: readonly DesignLayer[]): readonly DesignLayer[] => list.map((l) => { const to = made.get(l.id), next = to ? withFinished(l, to.was, to.imageSrc) : l; return next.children ? { ...next, children: put(next.children) } : next; });
  debug.log('design.laid', 'made', { board: board.id, layers: made.size });
  return store.redraw(board.id, (b) => ({ ...b, frames: b.frames.map((f) => ({ ...f, layers: put(f.layers) })) }));
}
