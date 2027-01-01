/**
 * DESIGN-LOGO-ON-A-PHOTO — a picture that lies on a flat surface of a photo. On the board it is an ordinary image layer: `imageSrc` is the finished
 * picture, clear around the surface, so the page, every saved file, a look-only link and a version that knows nothing of this all show the same.
 * `imageData` is the original picture with a few words inside (a PNG part other programs pass over): the surface and how the picture lies on it.
 * Every new finished picture is made from that original. Pure: the page and the service read it.
 */
import type { DesignLayer } from '../design-model.js';
import { crc, NO_STILL } from './embed-ref.js';
import { boxOf, cornersIn, goodCorners, layOn, pictureCorners, trueShape, type Corners, type Lay, type Sizes } from './on-surface.js';

export interface Laid extends Required<Lay> {
  /** The size of the layer the finished picture was made for; 0 while there is none. */
  readonly w: number;
  readonly h: number;
  /** The surface, as parts of the layer's box. */
  readonly corners: Corners;
  /** Multiplied with the photo beneath, as print is. */
  readonly printed: boolean;
}
/** How a picture is to lie; what is left out stays as it is. */
export interface Surface {
  /** Top left, top right, bottom right, bottom left, where the layer itself has its place. */
  readonly corners?: Corners;
  readonly fit?: Lay['fit'];
  /** Part of the largest that fits, 0.05 to 1. */
  readonly size?: number;
  readonly printed?: boolean;
}
type Box = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };

const PNG = 'data:image/png;base64,', HEAD = PNG.length + 44; // not-policy: a PNG's signature and its first part are 33 bytes, 44 letters
const OURS = 'elOn'; // lower case first: a program that does not know this part passes it over
const SAID_MOST = 1200; // not-policy: eight numbers and a few words, in letters
const SMALLEST = 0.05; // not-policy: a smaller picture cannot be seen
const kept = (n: number): number => Math.round(n * 1e5) / 1e5;
const bytesOf = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** How many letters of `imageData` are ours, 0 for none. */
function ours(data: string | undefined): number {
  if (!data?.startsWith(PNG) || data.length < HEAD + 16) return 0;
  try {
    const first = bytesOf(data.slice(HEAD, HEAD + 12)), size = new DataView(first.buffer).getUint32(0), letters = ((size + 12) / 3) * 4;
    return String.fromCharCode(...first.subarray(4, 8)) === OURS && Number.isInteger(letters) && letters <= SAID_MOST ? letters : 0;
  } catch { return 0; }
}
/** The original picture without our words. */
export const originalOf = (data: string): string => data.slice(0, HEAD) + data.slice(HEAD + ours(data));

function withWords(original: string, laid: Laid): string {
  let text = OURS + JSON.stringify([laid.w, laid.h, laid.corners.flatMap((p) => [kept(p.x), kept(p.y)]), laid.fit, kept(laid.size), laid.printed ? 1 : 0]);
  while ((text.length + 8) % 3) text += ' '; // whole groups of three: the letters of the picture itself stay as they are
  const said = new TextEncoder().encode(text), out = new Uint8Array(said.length + 8), view = new DataView(out.buffer);
  view.setUint32(0, said.length - 4); out.set(said, 4); view.setUint32(4 + said.length, crc(said));
  return original.slice(0, HEAD) + btoa(String.fromCharCode(...out)) + original.slice(HEAD);
}

/** How this layer lies on a surface, or null for every other layer. */
export function laidOf(layer: { readonly kind: string; readonly imageData?: string }): Laid | null {
  const letters = layer.kind === 'image' ? ours(layer.imageData) : 0;
  if (!letters) return null;
  try {
    const bytes = bytesOf(layer.imageData!.slice(HEAD, HEAD + letters)), [w, h, c, fit, size, printed] = JSON.parse(new TextDecoder().decode(bytes.subarray(8, bytes.length - 4))) as unknown[];
    if (![w, h, size].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) || (fit !== 'inside' && fit !== 'fill') || !Array.isArray(c) || c.length !== 8) return null;
    const at = (i: number): { x: number; y: number } => ({ x: c[i * 2] as number, y: c[i * 2 + 1] as number }), corners: Corners = [at(0), at(1), at(2), at(3)];
    return goodCorners(corners) ? { w: w as number, h: h as number, corners, fit, size: size as number, printed: printed === 1 } : null;
  } catch { return null; }
}
/** The size of a PNG, from its first part. */
export function pngSize(data: string): { readonly w: number; readonly h: number } {
  const view = new DataView(bytesOf(data.slice(PNG.length, HEAD)).buffer, 16);
  return { w: Math.max(1, view.getUint32(0)), h: Math.max(1, view.getUint32(4)) };
}
const turned = (corners: Corners, box: Box, degrees: number): Corners => {
  const a = (degrees * Math.PI) / 180, cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  return corners.map(({ x, y }) => ({ x: cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), y: cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a) })) as unknown as Corners;
};

/** The corners where the layer itself has its place. */
export const surfaceOf = (laid: Pick<Laid, 'corners'>, at: Box & { readonly rotate?: number }): Corners => (at.rotate ? turned(cornersIn(laid.corners, at), at, at.rotate) : cornersIn(laid.corners, at));

/** The layer lying on a surface, or lying there another way. What cannot be comes back as a sentence. The finished picture is made afterwards, from the original. */
export function layLayer(layer: DesignLayer, to: Surface): DesignLayer | string {
  const had = laidOf(layer), original = had ? originalOf(layer.imageData!) : layer.imageSrc, at = layer.at;
  if (layer.kind !== 'image' || !at || !original?.startsWith(PNG) || original.length < HEAD) return 'Only a picture can lie on a surface.';
  if (to.size !== undefined && !(to.size >= SMALLEST && to.size <= 1)) return 'The size of a picture on a surface is between 0.05 and 1.';
  if (to.fit !== undefined && to.fit !== 'inside' && to.fit !== 'fill') return 'A picture lies `inside` its surface or takes all of it (`fill`).';
  const flat = had?.corners ?? [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] as const, corners = to.corners ?? surfaceOf({ corners: flat }, at);
  if (!Array.isArray(corners) || corners.length !== 4 || !corners.every((p) => p && typeof p === 'object') || !goodCorners(corners)) return 'The four corners must go round the surface: top left, top right, bottom right, bottom left.';
  const box = boxOf(corners), { style, ...rest } = layer; // a fill, a line or a shadow would stand upright round the surface: only the strength goes along
  return { ...rest, ...(style?.opacity !== undefined ? { style: { opacity: style.opacity } } : {}), at: { x: box.x, y: box.y, w: box.w, h: box.h },
    imageData: withWords(original, { w: 0, h: 0, corners: box.parts, fit: to.fit ?? had?.fit ?? 'inside', size: to.size ?? had?.size ?? 1, printed: to.printed ?? had?.printed ?? false }) };
}
/** The original again, flat, in the middle of where the surface was. */
export function takeOff(layer: DesignLayer): DesignLayer | string {
  if (!laidOf(layer) || !layer.at) return 'This picture does not lie on a surface.';
  const { imageData, ...rest } = layer, original = originalOf(imageData!), { w, h } = pngSize(original), by = Math.min(layer.at.w / w, layer.at.h / h), wide = Math.max(1, Math.round(w * by)), high = Math.max(1, Math.round(h * by));
  return { ...rest, imageSrc: original, at: { x: Math.round(layer.at.x + (layer.at.w - wide) / 2), y: Math.round(layer.at.y + (layer.at.h - high) / 2), w: wide, h: high } };
}

/** Whether the finished picture was made for another size than the layer has now. */
export const isOld = (layer: DesignLayer, laid: Laid): boolean => !!layer.at && (laid.w !== layer.at.w || laid.h !== layer.at.h);
/** The photo the picture lies on: the nearest picture under the middle of the surface, or else the whole frame. Its middle is where the camera looked. */
export function photoUnder(list: readonly DesignLayer[], index: number, frame: { readonly width: number; readonly height: number }): Box {
  const at = list[index]!.at!, x = at.x + at.w / 2, y = at.y + at.h / 2;
  const photo = list.slice(0, index).reverse().find((l) => l.kind === 'image' && !l.hidden && l.at && !laidOf(l) && x >= l.at.x && x <= l.at.x + l.at.w && y >= l.at.y && y <= l.at.y + l.at.h);
  return photo?.at ?? { x: 0, y: 0, w: frame.width, h: frame.height };
}
/** The finished picture, `scale` points for one of the board. */
export function finished(picture: { readonly w: number; readonly h: number }, sizes: Sizes, laid: Laid, at: Box, photo: Box, scale: number): { readonly data: Uint8ClampedArray; readonly w: number; readonly h: number } {
  const own = cornersIn(laid.corners, { x: 0, y: 0, w: at.w, h: at.h }), onPhoto = own.map((p) => ({ x: p.x + at.x - photo.x, y: p.y + at.y - photo.y })) as unknown as Corners;
  const shape = trueShape(onPhoto, photo), w = Math.max(1, Math.round(at.w * scale)), h = Math.max(1, Math.round(at.h * scale));
  const to = pictureCorners(own, Number.isFinite(shape) && shape > 0 ? shape : at.w / at.h, picture.w / picture.h, laid).map((p) => ({ x: (p.x * w) / at.w, y: (p.y * h) / at.h })) as unknown as Corners;
  return { data: layOn(picture, sizes, to, w, h), w, h };
}
/** The layer with its finished picture, or the layer as it is when it was changed meanwhile. */
export const withFinished = (layer: DesignLayer, was: string, imageSrc: string): DesignLayer => {
  const laid = laidOf(layer);
  return laid && layer.imageData === was && layer.at ? { ...layer, imageSrc, imageData: withWords(originalOf(was), { ...laid, w: layer.at.w, h: layer.at.h }) } : layer;
};
/** For a board that is only looked at: how it lies, without the original. */
export const withoutOriginal = (data: string): string => NO_STILL.slice(0, HEAD) + data.slice(HEAD, HEAD + ours(data)) + NO_STILL.slice(HEAD);
/** What a copy for another board takes along. */
export const surfaceAlong = (layer: DesignLayer): { readonly imageSrc: string; readonly surface: Surface } | null => {
  const laid = laidOf(layer);
  return laid && layer.at ? { imageSrc: originalOf(layer.imageData!), surface: { corners: surfaceOf(laid, layer.at), fit: laid.fit, size: laid.size, printed: laid.printed } } : null;
};
