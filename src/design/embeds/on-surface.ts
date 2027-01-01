/**
 * DESIGN-LOGO-ON-A-PHOTO — a picture laid on a flat surface of a photo, by the four corners of that surface. One calculation for the page (while a corner
 * is dragged) and for the service (what the board keeps and every export shows). Pure: points in, points out.
 */
export interface Spot { readonly x: number; readonly y: number }
/** Of the surface as one stands before it: top left, top right, bottom right, bottom left. */
export type Corners = readonly [Spot, Spot, Spot, Spot];
/** Rows of red, green, blue, alpha. */
export interface Pixels { readonly data: Uint8Array | Uint8ClampedArray; readonly w: number; readonly h: number }
/** `inside`: keeps its proportions, in the middle of the surface, `size` = part of the largest that fits. `fill`: stretched to the corners. */
export interface Lay { readonly fit: 'inside' | 'fill'; readonly size?: number }

const cross = (a: Spot, b: Spot, c: Spot): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const apart = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);
const FLAT = 0.02; // not-policy: a corner this close to the line of its neighbours leaves nothing of the picture to see

/** Four corners of a surface seen from its front: none on a line with its neighbours, none crossed, not turned over. */
export function goodCorners(c: Corners): boolean {
  if (!c.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
  return c.every((p, i) => { const before = c[(i + 3) % 4]!, after = c[(i + 1) % 4]!; return cross(before, p, after) > FLAT * apart(before, p) * apart(p, after); });
}

type Nine = readonly [number, number, number, number, number, number, number, number, number];
/** From the square 0…1 to the four corners. */
function toCorners([a, b, c, d]: Corners): Nine {
  const sx = a.x - b.x + c.x - d.x, sy = a.y - b.y + c.y - d.y, x1 = b.x - c.x, x2 = d.x - c.x, y1 = b.y - c.y, y2 = d.y - c.y, by = x1 * y2 - x2 * y1;
  const g = (sx * y2 - x2 * sy) / by, h = (x1 * sy - sx * y1) / by;
  return [b.x - a.x + g * b.x, d.x - a.x + h * d.x, a.x, b.y - a.y + g * b.y, d.y - a.y + h * d.y, a.y, g, h, 1];
}
const back = ([a, b, c, d, e, f, g, h, i]: Nine): Nine => [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d];
const through = (m: Nine, x: number, y: number): Spot => { const z = m[6] * x + m[7] * y + m[8]; return { x: (m[0] * x + m[1] * y + m[2]) / z, y: (m[3] * x + m[4] * y + m[5]) / z }; };

/**
 * How wide the surface really is for its height, from its corners in a photo of this size (Zhang and He, whiteboard scanning). Where the photo does not say
 * how far the camera stood (the sides look parallel), an ordinary lens is taken.
 */
export function trueShape(c: Corners, photo: { readonly w: number; readonly h: number }): number {
  type V = readonly [number, number, number];
  const long = Math.max(photo.w, photo.h), at = (p: Spot): V => [(p.x - photo.w / 2) / long, (p.y - photo.h / 2) / long, 1];
  const x = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [m1, m2, m4, m3] = [at(c[0]), at(c[1]), at(c[2]), at(c[3])];
  const k2 = dot(x(m1, m4), m3) / dot(x(m2, m4), m3), k3 = dot(x(m1, m4), m2) / dot(x(m3, m4), m2);
  const n2: V = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 - 1], n3: V = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 - 1];
  const seen = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
  const LENS = 1.1, NEAR = 0.4, FAR = 6; // not-policy: how far lenses of phones and cameras stand from their picture, as parts of its longer side
  const f2 = Number.isFinite(seen) && seen > NEAR ** 2 && seen < FAR ** 2 ? seen : LENS ** 2, side = (n: V): number => (n[0] ** 2 + n[1] ** 2) / f2 + n[2] ** 2;
  return Math.sqrt(side(n2) / side(n3));
}

/** Where the picture lies on the surface, as parts of its width and height. */
function placeOn(shape: number, picture: number, lay: Lay): { readonly x: number; readonly y: number; readonly w: number; readonly h: number } {
  if (lay.fit === 'fill') return { x: 0, y: 0, w: 1, h: 1 };
  const size = Math.min(1, Math.max(0.05, lay.size ?? 1)), w = size * Math.min(1, picture / shape), h = size * Math.min(1, shape / picture); // not-policy: smaller cannot be seen
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}
/** The four corners of the picture itself. `shape`: width for height of the surface. */
export function pictureCorners(c: Corners, shape: number, picture: number, lay: Lay): Corners {
  const to = toCorners(c), p = placeOn(shape, picture, lay);
  return [through(to, p.x, p.y), through(to, p.x + p.w, p.y), through(to, p.x + p.w, p.y + p.h), through(to, p.x, p.y + p.h)];
}

/** The picture at half its size again and again, colours weighed by how solid they are: a small logo is an average, not a choice of points. */
export type Sizes = readonly { readonly d: Float32Array; readonly w: number; readonly h: number }[];
export function smaller(picture: Pixels): Sizes {
  const first = new Float32Array(picture.w * picture.h * 4);
  for (let i = 0; i < first.length; i += 4) { const a = picture.data[i + 3]! / 255; first[i] = picture.data[i]! * a; first[i + 1] = picture.data[i + 1]! * a; first[i + 2] = picture.data[i + 2]! * a; first[i + 3] = a; }
  const all = [{ d: first, w: picture.w, h: picture.h }];
  for (let last = all[0]!; last.w > 1 || last.h > 1;) {
    const w = Math.max(1, last.w >> 1), h = Math.max(1, last.h >> 1), d = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      // Everything of the larger one that lies under this point, an odd last row or column too.
      const x0 = Math.floor((x * last.w) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * last.w) / w)), y0 = Math.floor((y * last.h) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * last.h) / h)), n = (x1 - x0) * (y1 - y0), to = (y * w + x) * 4;
      for (let v = y0; v < y1; v += 1) for (let u = x0; u < x1; u += 1) for (let k = 0; k < 4; k += 1) d[to + k]! += last.d[(v * last.w + u) * 4 + k]! / n;
    }
    last = { d, w, h }; all.push(last);
  }
  return all;
}

/** The picture laid on its four corners, in a field of this size that is clear everywhere else. A hand that drags a corner gives the smaller ones it made before. */
export function layOn(picture: { readonly w: number; readonly h: number }, sizes: Sizes, corners: Corners, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4), from = back(toCorners(corners)), sum = new Float64Array(4);
  const inside = (p: Spot): boolean => p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1, front = (x: number, y: number): boolean => (from[6] * x + from[7] * y + from[8]) * (from[6] * corners[0].x + from[7] * corners[0].y + from[8]) > 0;
  const add = (level: { readonly d: Float32Array; readonly w: number; readonly h: number }, p: Spot): void => {
    const u = Math.min(level.w - 1, Math.max(0, p.x * level.w - 0.5)), v = Math.min(level.h - 1, Math.max(0, p.y * level.h - 0.5)), x = Math.floor(u), y = Math.floor(v), x2 = Math.min(level.w - 1, x + 1), y2 = Math.min(level.h - 1, y + 1), fx = u - x, fy = v - y;
    for (let k = 0; k < 4; k += 1) sum[k]! += (level.d[(y * level.w + x) * 4 + k]! * (1 - fx) + level.d[(y * level.w + x2) * 4 + k]! * fx) * (1 - fy) + (level.d[(y2 * level.w + x) * 4 + k]! * (1 - fx) + level.d[(y2 * level.w + x2) * 4 + k]! * fx) * fy;
  };
  const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y), left = Math.max(0, Math.floor(Math.min(...xs))), right = Math.min(w, Math.ceil(Math.max(...xs))), top = Math.max(0, Math.floor(Math.min(...ys))), bottom = Math.min(h, Math.ceil(Math.max(...ys)));
  for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) {
    const four = [through(from, x, y), through(from, x + 1, y), through(from, x + 1, y + 1), through(from, x, y + 1)] as const, whole = four.every(inside), n = whole ? 2 : 4;
    // How much of the picture one point of the field covers says which of the smaller ones to read.
    const step = Math.max(Math.hypot((four[1].x - four[0].x) * picture.w, (four[1].y - four[0].y) * picture.h), Math.hypot((four[3].x - four[0].x) * picture.w, (four[3].y - four[0].y) * picture.h));
    const level = sizes[Math.min(sizes.length - 1, Math.max(0, Math.floor(Math.log2(Math.max(1, step)))))]!;
    sum.fill(0);
    for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) { const px = x + (i + 0.5) / n, py = y + (j + 0.5) / n, p = through(from, px, py); if (inside(p) && front(px, py)) add(level, p); }
    const a = sum[3]! / (n * n), to = (y * w + x) * 4;
    if (a > 0) { out[to] = sum[0]! / sum[3]!; out[to + 1] = sum[1]! / sum[3]!; out[to + 2] = sum[2]! / sum[3]!; out[to + 3] = a * 255; }
  }
  return out;
}

/** The box round four corners, whole points, and the corners as parts of it. */
export function boxOf(c: Corners): { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly parts: Corners } {
  const xs = c.map((p) => p.x), ys = c.map((p) => p.y), x = Math.floor(Math.min(...xs)), y = Math.floor(Math.min(...ys)), w = Math.max(1, Math.ceil(Math.max(...xs)) - x), h = Math.max(1, Math.ceil(Math.max(...ys)) - y);
  const part = (p: Spot): Spot => ({ x: (p.x - x) / w, y: (p.y - y) / h });
  return { x, y, w, h, parts: [part(c[0]), part(c[1]), part(c[2]), part(c[3])] };
}
export const cornersIn = (parts: Corners, box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }): Corners => {
  const at = (p: Spot): Spot => ({ x: box.x + p.x * box.w, y: box.y + p.y * box.h });
  return [at(parts[0]), at(parts[1]), at(parts[2]), at(parts[3])];
};
