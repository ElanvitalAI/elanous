import { describe, expect, test } from 'bun:test';
import { checkStyleKitPaidRun, estimateStyleKitRunCost, isStyleKitUse, STYLE_KIT_USES, styleTokensForUse } from './style-kit-by-use.js';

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

  test('estimates paid run cost before execution and blocks above limit without approval', () => {
    const estimate = estimateStyleKitRunCost({ use: 'thumbnail', kind: 'board', variants: 2 });
    expect(estimate).toEqual({
      estimatedCostUsd: 0.08,
      currency: 'USD',
      label: 'Estimated cost: $0.08',
      use: 'thumbnail',
      kind: 'board',
    });

    const testUsd = 0.05;
    const withinLimit = checkStyleKitPaidRun({ use: 'newsletter', kind: 'board', limitUsd: testUsd });
    expect(withinLimit.allowed).toBe(true);

    const blocked = checkStyleKitPaidRun({ use: 'thumbnail', kind: 'board', variants: 2, limitUsd: testUsd });
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.reason).toBe('cost-approval-required');
      expect(blocked.message).toBe('Estimated cost ($0.08) exceeds limit ($0.05). Approve paid run to continue?');
    }

    const approved = checkStyleKitPaidRun({ use: 'thumbnail', kind: 'board', variants: 2, limitUsd: testUsd, approved: true });
    expect(approved.allowed).toBe(true);
  });

  test('invalid cost or limit fails closed instead of treating failure as zero', () => {
    expect(estimateStyleKitRunCost({ use: 'newsletter', unitCostUsd: Number.NaN })).toBeNull();
    expect(estimateStyleKitRunCost({ use: 'newsletter', variants: 0 })).toBeNull();

    const badCost = checkStyleKitPaidRun({ use: 'newsletter', unitCostUsd: -1 });
    expect(badCost.allowed).toBe(false);
    if (!badCost.allowed) expect(badCost.reason).toBe('cost-unavailable');

    const badLimit = checkStyleKitPaidRun({ use: 'newsletter', limitUsd: Number.NaN });
    expect(badLimit.allowed).toBe(false);
    if (!badLimit.allowed) expect(badLimit.reason).toBe('invalid-cost-limit');
  });
});
