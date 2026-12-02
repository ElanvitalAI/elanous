import { describe, expect, test } from 'bun:test';
import { railFacts, resolveTime } from './trigger-facts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

describe('railFacts (RAIL-ON-CONDITION-TRIGGER)', () => {
  test('main differs from installed → ahead', () => {
    expect(railFacts({ installedSha: A, mainSha: B })['rail.mainAhead']).toBe(true);
  });
  test('same commit (full or short installed) → not ahead', () => {
    expect(railFacts({ installedSha: A, mainSha: A })['rail.mainAhead']).toBe(false);
    expect(railFacts({ installedSha: A.slice(0, 12), mainSha: A })['rail.mainAhead']).toBe(false);
  });
  test('unknown side → undefined, never guessed ahead', () => {
    expect(railFacts({ installedSha: null, mainSha: B })['rail.mainAhead']).toBeUndefined();
    expect(railFacts({ installedSha: A })['rail.mainAhead']).toBeUndefined();
  });
  test('lastAt resolves as a time expression base', () => {
    const f = railFacts({ installedSha: A, mainSha: B, lastRailAt: '2026-12-02T01:00:00Z' });
    expect(resolveTime('rail.lastAt + 60m', f)).toBe(Date.parse('2026-12-02T02:00:00Z'));
    expect(resolveTime('rail.lastAt + 60m', railFacts({ installedSha: A, mainSha: B }))).toBeNull();
  });
});
