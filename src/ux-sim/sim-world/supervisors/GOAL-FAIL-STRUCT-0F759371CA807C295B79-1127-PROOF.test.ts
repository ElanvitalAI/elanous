import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { refusalWindow, type Row } from '../../../land-graph/train/refusals.js';
import { simWorldScenarios } from './GOAL-FAIL-STRUCT-0F759371CA807C295B79-1127-PROOF.js';

const T = parseTrainSituations(readFileSync(join(resolve(import.meta.dir, '../../../..'), 'graphs/land/train-situations.yaml'), 'utf8')).refusals!;
const NOW = Date.parse('2026-12-22T18:00:00Z');

test('supervisors/GOAL-FAIL-STRUCT-0F759371CA807C295B79-1127-PROOF keeps in-queue out of the refusal window', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['GOAL-FAIL-STRUCT-0F759371CA807C295B79-1127-PROOF']);
  const rows: Row[] = [1, 2, 3, 4].map(pr => ({
    at: new Date(NOW - 5 * 60_000).toISOString(), event: 'train.green-intake-skip', pr, why: 'in-queue',
  }));
  const real: Row = { at: new Date(NOW - 5 * 60_000).toISOString(), event: 'decision', action: 'refuse', cls: 'merge-conflict', pr: 9, why: 'merge-tree conflict' };
  const window = refusalWindow([...rows, real], NOW - 60 * 60_000, NOW, T);
  expect(window.total).toBe(1);
  expect(window.top.map(c => c.code)).toEqual(['merge-conflict']);
  expect(window.waits.map(w => w.id)).toEqual(['train-queue']);
});
