import { describe, expect, test } from 'bun:test';
import { contrastRatio, countClicks, countOverflows, countSmallTargets } from './design-metrics.js';

describe('design measurements', () => {
  test('contrast uses WCAG sRGB luminance and is symmetric', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBe(21);
    expect(contrastRatio('#ffffff', '#000000')).toBe(21);
    expect(contrastRatio('#abcdef', '#abcdef')).toBe(1);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.478089, 5);
    expect(() => contrastRatio('#fff', '#000000')).toThrow('Invalid sRGB color');
  });
  test('targets below 44 pixels on either axis are counted once', () => {
    expect(countSmallTargets([])).toBe(0);
    expect(countSmallTargets([{ width: 44, height: 44 }, { width: 43.99, height: 44 },
      { width: 44, height: 43 }, { width: 1, height: 1 }])).toBe(3);
  });
  test('overflow checks all edges relative to the container', () => {
    const container = { x: 10, y: 20, width: 100, height: 50 };
    expect(countOverflows(container, [])).toBe(0);
    expect(countOverflows(container, [{ x: 10, y: 20, width: 100, height: 50 },
      { x: 9, y: 20, width: 1, height: 1 }, { x: 10, y: 19, width: 1, height: 1 },
      { x: 110, y: 20, width: 1, height: 1 }, { x: 10, y: 70, width: 1, height: 1 }])).toBe(4);
  });
  test('counts only click actions in a trace', () => {
    expect(countClicks([])).toBe(0);
    expect(countClicks(['click', 'hover', 'click', 'keypress'])).toBe(2);
  });
});
