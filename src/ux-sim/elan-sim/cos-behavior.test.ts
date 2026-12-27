import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { lintBehavior, matchBehavior } from './behavior.js';

test('OP behavior table declares the three default row ids and lints', () => {
  const rows = lintBehavior(readFileSync('graphs/loop-agents/_organs/op/behavior.yaml', 'utf8'), 'organ:op');
  expect([...rows.keys()]).toEqual(['crown-direct', 'flood-digest', 'delegated-auto']);
});

test('an absent OP behavior row is unresolved and does not pass', () => {
  const rows = lintBehavior(readFileSync('graphs/loop-agents/_organs/op/behavior.yaml', 'utf8'), 'organ:op');
  const result = matchBehavior({ tick: 1, kind: 'behavior', row: 'missing' }, rows, undefined, undefined);
  expect(result.pass).toBe(false);
  expect(result.why).toContain('미정');
});
