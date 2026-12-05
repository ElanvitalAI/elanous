import { describe, expect, test } from 'bun:test';
import { validateRemoteChildUniverse } from './remote-child-universe.js';

const cases = [
  { universe: 'test', configDir: '/sandbox/test', treeSha: '0123456789abcdef0123456789abcdef01234567' },
  { universe: 'sim', configDir: '/sandbox/sim', treeSha: '123456789abcdef0123456789abcdef012345678' },
  { universe: 'prod', configDir: '/srv/elanous', treeSha: 'abcdef0123456789abcdef0123456789abcdef01' },
] as const;

describe('remote child universe envelope', () => {
  const expected = [
    { universe: 'test', configDir: '/sandbox/test', treeSha: '0123456789abcdef0123456789abcdef01234567' },
    { universe: 'sim', configDir: '/sandbox/sim', treeSha: '123456789abcdef0123456789abcdef012345678' },
    { universe: 'prod', configDir: '/srv/elanous', treeSha: 'abcdef0123456789abcdef0123456789abcdef01' },
  ] as const;
  for (const [index, parent] of cases.entries()) {
    test(`preserves ${parent.universe} literally`, () => {
      expect(validateRemoteChildUniverse(parent, { ...parent })).toEqual(expected[index]!);
    });
    test(`rejects missing and inconsistent ${parent.universe} fields`, () => {
      for (const field of ['universe', 'configDir', 'treeSha'] as const) {
        const missing = { ...parent, [field]: undefined };
        expect(() => validateRemoteChildUniverse(parent, missing)).toThrow();
        expect(() => validateRemoteChildUniverse(missing, parent)).toThrow();
        const other = cases.find(item => item.universe !== parent.universe)!;
        expect(() => validateRemoteChildUniverse(parent, { ...parent, [field]: other[field] })).toThrow();
        expect(() => validateRemoteChildUniverse({ ...parent, [field]: other[field] }, parent)).toThrow();
      }
    });
  }
  test('rejects malformed values even when both sides agree', () => {
    for (const invalid of [
      { universe: 'unknown', configDir: '/x', treeSha: '0123456789abcdef0123456789abcdef01234567' },
      { universe: 'test', configDir: '', treeSha: '0123456789abcdef0123456789abcdef01234567' },
      { universe: 'test', configDir: '/x', treeSha: 'abc' },
    ]) expect(() => validateRemoteChildUniverse(invalid, invalid)).toThrow();
  });
});
