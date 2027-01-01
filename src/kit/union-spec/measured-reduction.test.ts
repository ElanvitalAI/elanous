import { expect, test } from 'bun:test';
import { reduceMeasured } from './measured-reduction.js';

const groups = [{ name: 'Delivery', severity: 'high', rule: 'late', example: 'late' }];
const shards = [{ id: 's1', payload: ['a', 'b'] }, { id: 's2', payload: ['c'] }];
const row = (shard: string, output: string, ok = true) => ({ shard, output, ok, ranOn: 'fake',
  attempts: 1, // 출처: 내부 문서 `UNION-SPEC` §5 — scheduler starts at attempt 1.
});

test('counts every other answer once and exposes positive and negative discrepancies', () => {
  const good = [row('s1', '{"groups":[{"name":"Delivery","count":1}],"other":["b"]}'), row('s2', '{"groups":[{"name":"Delivery","count":1}],"other":[]}')];
  expect(reduceMeasured(shards, good, groups)).toEqual({ groups: [{ name: 'Delivery', count: 2 }], other: ['b'], inputCount: 3, counted: 3, open: [] });
  expect(reduceMeasured(shards, [good[0]!, row('s2', '{"groups":[{"name":"Delivery","count":0}],"other":[]}')], groups).open).toEqual(['Count discrepancy: counted 2, expected 3, difference -1.']);
  expect(reduceMeasured(shards, [good[0]!, row('s2', '{"groups":[{"name":"Delivery","count":2}],"other":[]}')], groups).open).toEqual(['Count discrepancy: counted 4, expected 3, difference 1.']);
});

test('unknown, malformed, missing or altered answers remain open, not zero successes', () => {
  for (const output of ['', 'unknown', '{', '{"groups":[{"name":"Delivery"}],"other":[]}', '{"groups":[{"name":"Delivery","count":-1}],"other":[]}', '{"groups":[{"name":"Delivery","count":1}],"other":["invented"]}']) {
    const result = reduceMeasured(shards, [row('s1', output), row('s2', '', false)], groups);
    expect(result.open.length).toBe(2);
    expect(result.open.join(' ')).toContain('Part s1:');
    expect(result.open.join(' ')).toContain('Part s2: part did not complete');
  }
});
