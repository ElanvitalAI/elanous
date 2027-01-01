import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expectedWords, wordsToExpect } from './words-to-expect.js';
import type { House } from './door-rules.js';

test('hints contain only words, in source order, without duplicates and bounded', () => {
  expect(wordsToExpect(['방명록 건배사', '방명록'], ['화장실 2층'], ['엘라누스 엘란'])).toEqual(['방명록', '건배사', '화장실', '층', '엘라누스', '엘란']);
  const many = Array.from({ length: 70 }, (_, i) => String.fromCodePoint(0xac00 + i)); // not-policy: exercise the hint bound
  expect(wordsToExpect(many, [], []).length).toBe(60); // not-policy: requested maximum
});

test('only private host context is read, and ordinary days get no hints', () => {
  const root = mkdtempSync(join(tmpdir(), 'expected-words-'));
  try {
    mkdirSync(join(root, 'device-door')); const file = join(root, 'device-door', 'expected-words.json');
    writeFileSync(file, JSON.stringify({ facts: ['화장실 2층'], screens: ['엘란'] }), { mode: 0o600 });
    let guests = true;
    const rule = expectedWords({ root, sources: { invite: () => guests ? ['방명록'] : undefined } } as House);
    expect(rule.welcome!(null as never)).toEqual({ contextualStrings: ['방명록', '화장실', '층', '엘란'] });
    if (process.platform !== 'win32') {
      chmodSync(file, 0o644);
      expect(rule.welcome!(null as never)).toEqual({ contextualStrings: ['방명록'] });
    }
    guests = false;
    expect(rule.welcome!(null as never)).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
