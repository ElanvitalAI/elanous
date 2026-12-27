import { expect, test } from 'bun:test';
import { parseScreenerJson } from './screener-presets.js';

test('screener distinguishes an empty result from a failed or malformed response', () => {
  expect(parseScreenerJson('banner\n[]\n')).toEqual([]);
  for (const value of ['', 'unknown', 'banner\n[{broken}]', '[null]', '[{"name":"missing symbol"}]']) {
    expect(() => parseScreenerJson(value)).toThrow();
  }
});
