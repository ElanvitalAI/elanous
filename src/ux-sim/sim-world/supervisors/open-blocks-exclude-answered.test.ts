import { describe, expect, test } from 'bun:test';
import { countOpenBlocks, openBlocksAllBoards } from '../../../fed-state/block-clock.js';
import type { BlockClock } from '../../../kit/work-pull/index.js';

const at = '2026-12-08T00:00:00.000Z';
const now = Date.parse('2026-12-08T01:00:00.000Z');
const clock: BlockClock = {
  answerMin: 10, escalateMin: 20, releaseMin: 120,
  escalateTo: 'OP', escalateLadder: ['OP'], sender: 'OP',
};

describe('countOpenBlocks: open blocks answered via block-view timestamp', () => {
  test('answered-only: open 0 and answeredAwaitingClose 1', () => {
    const counts = countOpenBlocks([{ on: 'RES', at, answeredAtMs: now - 1000 }], now, clock);
    expect(counts.total).toBe(0);
    expect(counts.answeredAwaitingClose).toBe(1);
    expect(counts.byOn).toEqual({});
    expect(counts.pastAnswerMin).toBe(0);
  });

  test('mixed: open 1 and answeredAwaitingClose 1', () => {
    const counts = countOpenBlocks([
      { on: 'RES', at, answeredAtMs: now - 1000 },
      { on: 'OP', at },
    ], now, clock);
    expect(counts.total).toBe(1);
    expect(counts.answeredAwaitingClose).toBe(1);
    expect(counts.byOn).toEqual({ OP: 1 });
    expect(counts.pastAnswerMin).toBe(1);
  });

  test('unanswered blocks remain open even without a clock', () => {
    const counts = countOpenBlocks([{ on: 'RES', at }], now, null);
    expect(counts.total).toBe(1);
    expect(counts.answeredAwaitingClose).toBe(0);
    expect(counts.byOn).toEqual({ RES: 1 });
  });

  test('closed blocks are excluded from unanswered and answered-awaiting-close', () => {
    const rows = [
      { op: 'block', version: '0.4.9', cell: 'A', by: 'HAND-05', on: 'RES', at },
      { op: 'resume', version: '0.4.9', cell: 'A', by: 'HAND-05', on: 'RES', at },
    ];
    const counts = countOpenBlocks(openBlocksAllBoards(rows), now, clock);
    expect(counts.total).toBe(0);
    expect(counts.answeredAwaitingClose).toBe(0);
    expect(counts.byOn).toEqual({});
  });

  test('an answer predating its block does not answer the new block', () => {
    const counts = countOpenBlocks([{ on: 'RES', at, answeredAtMs: Date.parse(at) - 1 }], now, clock);
    expect(counts.total).toBe(1);
    expect(counts.answeredAwaitingClose).toBe(0);
    expect(counts.byOn).toEqual({ RES: 1 });
    expect(counts.pastAnswerMin).toBe(1);
  });
});
