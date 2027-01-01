// PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER — the gate covers this expect shard only when a changed test imports it.
import { expect, test } from 'bun:test';
import expectShard from './promise-kept-m5-captain-fanout-smart-router.json';

test('the promise-kept-m5-captain-fanout-smart-router expect shard has a green row', () => {
  const shard = expectShard as {
    schema?: number;
    entries?: Record<string, { expect?: string; greenSince?: string }>;
  };
  expect(shard.schema).toBe(1);
  expect(shard.entries?.['elan-organ/PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER']).toMatchObject({
    expect: 'green',
    greenSince: '2026-12-28 PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER',
  });
});
