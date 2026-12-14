import { expect, test } from 'bun:test';
import { countFeatureQueue } from './feature-queue.js';

test('counts only queued implementation goals, including legacy rows, never repairs', () => {
  const rows = Object.fromEntries(Array.from({length: 15}, (_, i) => [`LAND-REPAIR-${i}`, {status: 'verified', kind: i % 2 ? 'land-repair' : undefined}]));
  expect(countFeatureQueue({...rows, feature: {status: 'routed', kind: 'implement'}, legacy: {status: 'written'}, other: {status: 'verified', kind: 'sim-scene'}, done: {status: 'done', kind: 'implement'}, 'LAND-REPAIR-mislabeled': {status: 'verified', kind: 'implement'}}, ['routed', 'written', 'verified'])).toBe(2);
});
