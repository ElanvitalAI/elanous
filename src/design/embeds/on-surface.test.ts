import { describe, expect, test } from 'bun:test';
import { boxOf, cornersIn, goodCorners, layOn as laid, pictureCorners, smaller, trueShape, type Corners, type Pixels, type Spot } from './on-surface.js';

const layOn = (picture: Pixels, corners: Corners, w: number, h: number): Uint8ClampedArray => laid(picture, smaller(picture), corners, w, h);
const at = (...n: readonly number[]): Corners => [0, 2, 4, 6].map((i) => ({ x: n[i]!, y: n[i + 1]! })) as unknown as Corners;
const flat = at(10, 10, 90, 10, 90, 50, 10, 50);
/** Left half red, right half blue. */
const twoHalves = (w: number, h: number): Pixels => ({ w, h, data: Uint8Array.from({ length: w * h * 4 }, (_, i) => { const right = (i >> 2) % w >= w / 2; return [right ? 0 : 255, 0, right ? 255 : 0, 255][i % 4]!; }) });
const dot = (d: Uint8ClampedArray, w: number, x: number, y: number): number[] => [...d.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
/** A real rectangle, turned in space, as a camera sees it. */
function seen(wide: number, high: number, turn: number, tilt: number, lens: number, photo: { w: number; h: number }): Corners {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const x = (a! * wide) / 2, y = (b! * high) / 2, x1 = x * Math.cos(turn), z1 = x * Math.sin(turn), y2 = y * Math.cos(tilt) - z1 * Math.sin(tilt), z = y * Math.sin(tilt) + z1 * Math.cos(tilt) + 4;
    return { x: photo.w / 2 + (lens * photo.w * (x1 + 0.2)) / z, y: photo.h / 2 + (lens * photo.w * (y2 - 0.1)) / z } satisfies Spot;
  }) as unknown as Corners;
}

describe('a picture on a flat surface', () => {
  test('four corners seen from the front are taken; crossed, turned over or on one line are not', () => {
    expect(goodCorners(flat)).toBe(true);
    expect(goodCorners(at(20, 10, 90, 25, 80, 60, 10, 50))).toBe(true);
    for (const bad of [at(10, 10, 90, 50, 90, 10, 10, 50), at(90, 10, 10, 10, 10, 50, 90, 50), at(10, 10, 50, 10, 90, 10, 10, 50), at(10, 10, 10, 10, 90, 50, 10, 50), at(10, 10, 90, 10, 30, 20, 10, 50), at(NaN, 10, 90, 10, 90, 50, 10, 50)]) expect(goodCorners(bad)).toBe(false);
  });
  test('it stands between its corners, the right way round, and everything else is clear', () => {
    const d = layOn(twoHalves(40, 20), flat, 100, 60);
    expect(dot(d, 100, 20, 30)).toEqual([255, 0, 0, 255]);
    expect(dot(d, 100, 80, 30)).toEqual([0, 0, 255, 255]);
    for (const [x, y] of [[5, 30], [95, 30], [50, 5], [50, 55]]) expect(dot(d, 100, x!, y!)[3]).toBe(0);
  });
  test('what is farther away is smaller: the middle of the picture moves towards the far side', () => {
    // The right side is far away, half as high.
    const d = layOn(twoHalves(400, 200), at(0, 0, 100, 25, 100, 75, 0, 100), 100, 100);
    const change = Array.from({ length: 100 }, (_, x) => dot(d, 100, x, 50)).findIndex((p) => p[2]! > p[0]!);
    expect(Math.abs(change - 100 * (2 / 3))).toBeLessThanOrEqual(1); // source: #66328
  });
  test('a slanted edge is soft, and clear parts of a picture give no dark rim', () => {
    const w = 60, half: Pixels = { w: 20, h: 20, data: Uint8Array.from({ length: 1600 }, (_, i) => ((i >> 2) % 20 < 10 ? [255, 200, 0, 255][i % 4]! : 0)) };
    const d = layOn(half, at(10, 5, 50, 15, 45, 50, 5, 40), w, 60), some = Array.from({ length: w * 60 }, (_, i) => [...d.subarray(i * 4, i * 4 + 4)]).filter((p) => p[3]! > 0);
    expect(some.some((p) => p[3]! > 20 && p[3]! < 235)).toBe(true);
    for (const p of some.filter((q) => q[3]! > 8)) { expect(p[0]!).toBeGreaterThan(245); expect(Math.abs(p[1]! - 200)).toBeLessThan(8); } // source: #66328
  });
  test('a fine pattern made small is its average, not a choice of points', () => {
    const lines: Pixels = { w: 512, h: 512, data: Uint8Array.from({ length: 512 * 512 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i >> 2) % 2 ? 255 : 0)) };
    const d = layOn(lines, at(2, 2, 30, 2, 30, 30, 2, 30), 32, 32);
    for (let y = 4; y < 28; y += 1) for (let x = 4; x < 28; x += 1) expect(Math.abs(dot(d, 32, x, y)[0]! - 127)).toBeLessThan(6); // source: #66328
  });
  test('the proportions of a turned surface are found again from its corners', () => {
    const photo = { w: 1600, h: 1200 };
    for (const [w, h, turn, tilt, lens] of [[2, 1, 0.6, 0.3, 0.9], [1, 2.2, -0.7, 0.25, 1.2], [1.6, 1, 0.4, -0.5, 0.8]] as const) expect(Math.abs(trueShape(seen(w, h, turn, tilt, lens, photo), photo) / (w / h) - 1)).toBeLessThan(0.01); // source: #66328
    expect(trueShape(at(100, 100, 500, 100, 500, 300, 100, 300), photo)).toBeCloseTo(2, 5);
    // Turned one way only: the photo does not say how far the camera stood. An ordinary lens comes near.
    expect(Math.abs(trueShape(seen(2, 1, 0.6, 0, 1.0, photo), photo) / 2 - 1)).toBeLessThan(0.1); // source: #66328
  });
  test('inside: it keeps its proportions and stands in the middle; fill: it takes the whole surface', () => {
    const inside = pictureCorners(at(0, 0, 200, 0, 200, 100, 0, 100), 2, 1, { fit: 'inside', size: 0.5 }); // source: #66328
    expect(inside.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([[75, 25], [125, 25], [125, 75], [75, 75]]);
    const c = at(3, 4, 120, 20, 110, 90, 8, 70);
    pictureCorners(c, 2, 1, { fit: 'fill' }).forEach((p, i) => { expect(p.x).toBeCloseTo(c[i]!.x, 6); expect(p.y).toBeCloseTo(c[i]!.y, 6); });
  });
  test('corners kept as parts of their box come back where they were, and go along when the box changes', () => {
    const c = at(20.4, 10, 90, 25.2, 80, 60.9, 10.1, 50), box = boxOf(c);
    expect([box.x, box.y, box.w, box.h]).toEqual([10, 10, 80, 51]);
    cornersIn(box.parts, box).forEach((p, i) => { expect(p.x).toBeCloseTo(c[i]!.x, 9); expect(p.y).toBeCloseTo(c[i]!.y, 9); });
    expect(cornersIn(box.parts, { x: 0, y: 0, w: 160, h: 102 })[1]!.x).toBeCloseTo(160, 9);
  });
});
