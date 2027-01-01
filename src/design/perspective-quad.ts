/**
 * DESIGN-LOGO-ON-A-PHOTO — 4-corner perspective quad math and blend modes for placing an original logo
 * onto a flat surface in a photo without AI redrawing.
 */

export interface DesignPoint {
  readonly x: number;
  readonly y: number;
}

/** Four corners in frame coordinates: [top-left, top-right, bottom-right, bottom-left]. */
export type DesignQuad = readonly [DesignPoint, DesignPoint, DesignPoint, DesignPoint];

export const DESIGN_BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten'] as const;
export type DesignBlendMode = (typeof DESIGN_BLEND_MODES)[number];

const QUAD_COORD_MAX = 100_000; // not-policy: matches PLACE_MAX in free-canvas.ts
const QUAD_CROSS_EPS = 1e-2; // not-policy: minimum cross-product magnitude (px^2) to reject collinear/degenerate quads

const isCoord = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= QUAD_COORD_MAX;

const isPoint = (v: unknown): v is DesignPoint =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v) && isCoord((v as DesignPoint).x) && isCoord((v as DesignPoint).y);

const cross2 = (a: DesignPoint, b: DesignPoint, c: DesignPoint): number =>
  (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);

export const isDesignBlendMode = (v: unknown): v is DesignBlendMode =>
  typeof v === 'string' && (DESIGN_BLEND_MODES as readonly string[]).includes(v);

/** True when `v` is 4 finite points forming a strictly convex, non-crossing, non-collinear quadrilateral. */
export function isValidQuad(v: unknown): v is DesignQuad {
  if (!Array.isArray(v) || v.length !== 4 || !v.every(isPoint)) return false;
  const p0 = v[0]!;
  const p1 = v[1]!;
  const p2 = v[2]!;
  const p3 = v[3]!;
  const c0 = cross2(p0, p1, p2);
  const c1 = cross2(p1, p2, p3);
  const c2 = cross2(p2, p3, p0);
  const c3 = cross2(p3, p0, p1);
  if (Math.abs(c0) <= QUAD_CROSS_EPS || Math.abs(c1) <= QUAD_CROSS_EPS || Math.abs(c2) <= QUAD_CROSS_EPS || Math.abs(c3) <= QUAD_CROSS_EPS) {
    return false;
  }
  const s0 = c0 > 0;
  return (c1 > 0) === s0 && (c2 > 0) === s0 && (c3 > 0) === s0;
}

export function quadBounds(q: DesignQuad): { readonly x: number; readonly y: number; readonly w: number; readonly h: number } {
  const xs = q.map((p) => p.x);
  const ys = q.map((p) => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

export function defaultQuad(at: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }): DesignQuad {
  return [
    { x: at.x, y: at.y },
    { x: at.x + at.w, y: at.y },
    { x: at.x + at.w, y: at.y + at.h },
    { x: at.x, y: at.y + at.h },
  ];
}

/**
 * Move one corner of a quad. If the move would make edges cross or three corners lie on one line,
 * the quad is returned unchanged (pinned to the last valid position).
 */
export function moveQuadCorner(q: DesignQuad, index: 0 | 1 | 2 | 3, to: DesignPoint): DesignQuad {
  if (!isPoint(to)) return q;
  const next: [DesignPoint, DesignPoint, DesignPoint, DesignPoint] = [q[0], q[1], q[2], q[3]];
  next[index] = { x: to.x, y: to.y };
  return isValidQuad(next) ? next : q;
}

export function translateQuad(q: DesignQuad, dx: number, dy: number): DesignQuad {
  return [
    { x: q[0].x + dx, y: q[0].y + dy },
    { x: q[1].x + dx, y: q[1].y + dy },
    { x: q[2].x + dx, y: q[2].y + dy },
    { x: q[3].x + dx, y: q[3].y + dy },
  ];
}

export type HomographyMatrix = readonly [number, number, number, number, number, number, number, number, number];

/**
 * Solve the 3x3 projective homography H mapping `src[i]` -> `dst[i]` for i = 0..3.
 * Returns `null` if either quad is degenerate/crossing/collinear.
 */
export function computeHomography(src: DesignQuad, dst: DesignQuad): HomographyMatrix | null {
  if (!isValidQuad(src) || !isValidQuad(dst)) return null;
  // 8x9 augmented matrix for Ah = b where h = [h0, h1, h2, h3, h4, h5, h6, h7]^T and h8 = 1.
  const m: number[][] = [];
  for (let i = 0; i < 4; i += 1) {
    const sx = src[i]!.x;
    const sy = src[i]!.y;
    const dx = dst[i]!.x;
    const dy = dst[i]!.y;
    m.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy, dx]);
    m.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy, dy]);
  }

  for (let col = 0; col < 8; col += 1) {
    let pivot = col;
    let best = Math.abs(m[col]![col]!);
    for (let row = col + 1; row < 8; row += 1) {
      const val = Math.abs(m[row]![col]!);
      if (val > best) {
        best = val;
        pivot = row;
      }
    }
    if (best < 1e-10) return null;
    if (pivot !== col) {
      const tmp = m[col]!;
      m[col] = m[pivot]!;
      m[pivot] = tmp;
    }
    const diag = m[col]![col]!;
    for (let j = col; j < 9; j += 1) m[col]![j]! /= diag;
    for (let row = 0; row < 8; row += 1) {
      if (row === col) continue;
      const factor = m[row]![col]!;
      if (factor === 0) continue;
      for (let j = col; j < 9; j += 1) {
        m[row]![j]! -= factor * m[col]![j]!;
      }
    }
  }

  const h = m.map((row) => row[8]!);
  if (h.some((v) => !Number.isFinite(v))) return null;
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
}

/** CSS `matrix3d(...)` mapping `(0,0),(w,0),(w,h),(0,h)` to `dst` with `transform-origin: 0 0`. */
export function quadMatrix3d(w: number, h: number, dst: DesignQuad): string | null {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const src: DesignQuad = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  const m = computeHomography(src, dst);
  if (!m) return null;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = m;
  const f = (n: number): string => (Math.abs(n) < 1e-12 ? '0' : Number(n.toFixed(8)).toString());
  return `matrix3d(${f(h0)}, ${f(h3)}, 0, ${f(h6)}, ${f(h1)}, ${f(h4)}, 0, ${f(h7)}, 0, 0, 1, 0, ${f(h2)}, ${f(h5)}, 0, 1)`;
}
