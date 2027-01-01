import { describe, expect, test } from 'bun:test';
import { distinctMemberIds } from './promise-kept-m5-union-scale-out-pack.js';

describe('union receipt member identities', () => {
  test('duplicate and blank entries cannot meet the five-member threshold', () => {
    expect(distinctMemberIds([{ part: 'a' }, { part: 'b' }, { part: 'c' }, { part: 'd' }, { part: 'a' }, { part: ' ' }, {}])).toEqual(['a', 'b', 'c', 'd']);
    expect(distinctMemberIds(['a', 'b', 'c', 'd', 'e'].map(part => ({ part })))).toHaveLength(5);
  });
});
