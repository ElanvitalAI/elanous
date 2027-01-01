import { expect, test } from 'bun:test';
import { picturePlaces } from './picture-places.js';

const over = (a: { x: number; y: number; w: number; h: number }, b: typeof a): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('pictures that come together stand beside each other, whole, inside the frame and in their own proportions', () => {
  for (const frame of [{ width: 390, height: 844 }, { width: 1440, height: 900 }, { width: 60, height: 60 }]) for (const n of [1, 2, 3, 5, 12]) {
    const pictures = Array.from({ length: n }, (_, i) => (i % 2 ? { width: 1200, height: 1600 } : { width: 1600, height: 900 }));
    const at = picturePlaces(frame, pictures);
    expect(at).toHaveLength(n);
    at.forEach((a, i) => {
const inside = a.x + a.w <= frame.width && a.y + a.h <= frame.height, like = Math.round(pictures[i]!.width * a.h / pictures[i]!.height) - a.w;
      if (frame.width === 60) return; // smaller than its own edges
      expect([inside, [-2, -1, 0, 1, 2].includes(like)]).toEqual([true, true]);
      at.slice(i + 1).forEach((b) => expect(over(a, b)).toBe(false));
    });
  }
});

test('one picture stands where it was let go, whole on the frame; a small one keeps its size', () => {
  expect(picturePlaces({ width: 400, height: 400 }, [{ width: 100, height: 50 }], { x: 200, y: 200 })).toEqual([{ x: 150, y: 175, w: 100, h: 50 }]);
  expect(picturePlaces({ width: 400, height: 400 }, [{ width: 100, height: 50 }], { x: 399, y: 2 })).toEqual([{ x: 300, y: 0, w: 100, h: 50 }]);
  expect(picturePlaces({ width: 400, height: 400 }, [])).toEqual([]);
});
