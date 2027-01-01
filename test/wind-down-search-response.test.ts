import { describe, expect, test } from 'bun:test';
import { readOnlyHere } from '../src/res-graphs/wind-down.js';

describe('wind-down search response', () => {
  test('rejects incomplete, failed, and malformed responses', () => {
    for (const stdout of ['', 'ONLY\tchanges\nSEARCHED\n', 'unknown\nSEARCHED\n', 'ONLY\tunknown\t/tmp/file\nSEARCHED\n', 'ONLY\tchanges\t/tmp/file\textra\nSEARCHED\n']) {
      expect(readOnlyHere({ status: 0, stdout })).toBeNull();
    }
    expect(readOnlyHere({ status: 1, stdout: 'SEARCHED\n' })).toBeNull();
    expect(readOnlyHere({ status: null, stdout: 'SEARCHED\n' })).toBeNull();
  });
  test('accepts completed empty and valid inventories', () => {
    expect(readOnlyHere({ status: 0, stdout: 'SEARCHED\n' })).toEqual([]);
    expect(readOnlyHere({ status: 0, stdout: 'ONLY\tunreadable\t/tmp/file\nONLY\tchanges\t/home/work\nSEARCHED\n' })).toEqual(['/tmp/file (unreadable)', '/home/work (changes)']);
  });
});
