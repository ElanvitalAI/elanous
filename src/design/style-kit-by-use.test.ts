import { describe, expect, test } from 'bun:test';
import { isStyleKitUse, STYLE_KIT_USES, styleTokensForUse } from './style-kit-by-use.js';

describe('style kit by use', () => {
  test('every use carries the complete shared token kit', () => {
    for (const use of STYLE_KIT_USES) {
      expect(Object.keys(styleTokensForUse(use)).sort()).toEqual(['--accent', '--bg', '--font-body', '--font-display', '--highlight']);
    }
    expect(styleTokensForUse('newsletter')['--accent']).toBe('#365cff');
    expect(styleTokensForUse('thumbnail')['--bg']).toBe('#101114');
  });

  test('only the kit uses are valid', () => {
    expect(isStyleKitUse('newsletter')).toBe(true);
    expect(isStyleKitUse('thumbnail')).toBe(true);
    expect(isStyleKitUse('poster')).toBe(false);
    expect(isStyleKitUse('')).toBe(false);
    expect(isStyleKitUse(undefined)).toBe(false);
  });
});
