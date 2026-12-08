import { expect, test } from 'bun:test';
import { countOpenBlocks, openBlocksLine } from '../../../fed-state/block-clock.js';
import type { BlockClock } from '../../../kit/work-pull/index.js';
import { reproduceAnsweredBlockMiscount } from './open-blocks-exclude-answered.js';

const CLOCK: BlockClock = {
  answerMin: 45,
  escalateMin: 65,
  releaseMin: 90,
  escalateTo: 'OP',
  escalateLadder: ['OP'],
  sender: 'BLOCK-CLOCK',
};

test('OPEN-BLOCKS-COUNT-EXCLUDE-ANSWERED-1 reproduces answered block miscount in countOpenBlocks on origin/main', () => {
  const repro = reproduceAnsweredBlockMiscount();

  expect(repro.openRowsCount).toBe(1);
  expect(repro.answersCount).toBe(1);
  expect(repro.miscountedAsOpen).toBe(true);
  expect(repro.counts).toEqual({
    total: 1,
    byOn: { TC: 1 },
    pastAnswerMin: 1,
    answerMin: 45,
  });
  expect(repro.line).toBe('open blocks 1: TC 1 (≥45m old 1)');

  // Even when a block row carries an answered flag directly, origin/main countOpenBlocks ignores it.
  const nowMs = Date.parse('2026-12-08T06:30:00.000Z');
  const direct = countOpenBlocks(
    [{ on: 'TC', at: '2026-12-08T05:30:00.000Z', answered: true } as { on: string; at: string }],
    nowMs,
    CLOCK,
  );
  expect(direct).toEqual({
    total: 1,
    byOn: { TC: 1 },
    pastAnswerMin: 1,
    answerMin: 45,
  });
  expect(openBlocksLine(direct)).toBe('open blocks 1: TC 1 (≥45m old 1)');
});
