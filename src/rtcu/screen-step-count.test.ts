import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareScreenSteps, keepCount, readLastCount, screenStepsOf } from './screen-step-count';

describe('screen step counts', () => {
  test('counts only accessibility and pixel steps', () => {
    expect(screenStepsOf([{ layer: 'api' }, { layer: 'dom' }, { layer: 'ax' }, { layer: 'pixel' }, { layer: 'pixel' }])).toBe(3);
    expect(screenStepsOf([])).toBe(0);
  });
  test('warns only on an increase', () => {
    expect(compareScreenSteps(null, 3)).toEqual({ more: 0, line: null });
    expect(compareScreenSteps(3, 1)).toEqual({ more: 0, line: null });
    expect(compareScreenSteps(1, 1)).toEqual({ more: 0, line: null });
    expect(compareScreenSteps(1, 3)).toEqual({ more: 2, line: 'This run used the screen 3 times, 2 more than last time' });
  });
  test('persists separately and treats corrupt or missing data as unknown', () => {
    const dir = mkdtempSync(join(tmpdir(), 'screen-count-'));
    try {
      expect(readLastCount(dir, '../first')).toBeNull();
      keepCount(dir, '../first', 3);
      keepCount(dir, 'second', 1);
      expect(readLastCount(dir, '../first')).toBe(3);
      expect(readLastCount(dir, 'second')).toBe(1);
      expect(() => keepCount(dir, 'second', -1)).toThrow();
      expect(readLastCount(dir, 'second')).toBe(1);
      for (const file of readdirSync(dir)) writeFileSync(join(dir, file), 'not json');
      expect(readLastCount(dir, '../first')).toBeNull();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
