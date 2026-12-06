import { describe, expect, test } from 'bun:test';
import { takeWorkbenchHint, WORKBENCH_HINT, WORKBENCH_HINT_KEY } from './workbench-hint';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, m };
};

describe('workbench hint (DESKTOP-SIDE-PANEL-WORK)', () => {
  test('shown once, then remembered', () => {
    const s = memory();
    expect(takeWorkbenchHint(s)).toBe(true);
    expect(s.m.get(WORKBENCH_HINT_KEY)).toBe('1');
    expect(takeWorkbenchHint(s)).toBe(false);
  });
  test('no storage or a throwing storage: not shown', () => {
    expect(takeWorkbenchHint(null)).toBe(false);
    expect(takeWorkbenchHint({ getItem: () => { throw new Error('denied'); }, setItem: () => undefined })).toBe(false);
  });
  test('the words', () => {
    expect(WORKBENCH_HINT).toBe('Centre = your workbench · Right = tools and work status');
  });
});
