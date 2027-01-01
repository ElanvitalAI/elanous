import { expect, test } from 'bun:test';
import { inkSvg, validInk } from './guest-ink.js';

test('handwriting is rendered as scalable paths without interpretation', () => {
  const strokes = Array.from({ length: 40 }, (_, i) => [[i / 40, 0], [i / 40, 1]]); // not-policy: simulated forty-stroke sheet
  const svg = inkSvg(strokes);
  expect(svg).toContain('viewBox="0 0 1 1"');
  expect(svg?.match(/<path /g)?.length).toBe(40);
  expect(svg).not.toContain('<text');
  expect(inkSvg([])).toBeUndefined();
  expect(inkSvg([[[2, 0]]])).toBeUndefined();
  expect(inkSvg([[[0.5, 0.5]]])).toContain('M 0.5 0.5 L 0.5 0.5');
  expect(validInk([Array.from({ length: 4001 }, () => [0, 0])])).toBe(false); // not-policy: one over the maximum
});
