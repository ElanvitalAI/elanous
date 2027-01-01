import { describe, expect, test } from 'bun:test';
import { cleanSaid, readSaidPolicy } from './said.js';

const policy = readSaidPolicy('graphs/policies/said-words.yaml');
const words = [{ heard: '엘라누스', meant: '엘라누스' }, { heard: '릴리즈', meant: '릴리스' }];

describe('spoken words', () => {
  test('removes listed fillers and applies a spelling', () => {
    expect(cleanSaid('어 엘라누스 릴리즈 노트 음 짧게 해 줘.', words, policy)).toBe('엘라누스 릴리스 노트 짧게 해 줘.');
  });
  test('does not change a word inside another or remove meaningful 그', () => {
    expect(cleanSaid('그 릴리즈판 album', words, policy)).toBe('그 릴리즈판 album');
  });
  test('treats entries as literal text and does not cascade replacements', () => {
    expect(cleanSaid('a.b c', [{ heard: 'a.b', meant: 'c' }, { heard: 'c', meant: 'd' }], policy)).toBe('c d');
  });
});
