import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  countOpenBlocks,
  openBlocksAllBoards,
  openBlocksLine,
  type OpenBlockCounts,
} from '../../../fed-state/block-clock.js';
import type { BlockClock } from '../../../kit/work-pull/index.js';
import { appendBlockAnswer, blockAnswersPath, readBlockAnswers, type BlockAnswerRow } from '../../../kit/work-pull/block-answers.js';
import { cellBlocksPath, readCellBlockRows } from '../../../steward/space/cell-block.js';

export interface AnsweredBlockMiscountRepro {
  readonly openRowsCount: number;
  readonly answersCount: number;
  readonly counts: OpenBlockCounts;
  readonly line: string;
  readonly miscountedAsOpen: boolean;
}

/**
 * Reproduce on origin/main that `countOpenBlocks` counts a block with a matching
 * `block-answers.jsonl` answer row as an open/unanswered block.
 */
export function reproduceAnsweredBlockMiscount(): AnsweredBlockMiscountRepro {
  const root = mkdtempSync(join(tmpdir(), 'open-blocks-answered-repro-'));
  try {
    const version = '0.4.9';
    const cell = 'SYNTHETIC-ANSWERED-BLOCK';
    const blockAt = '2026-12-08T05:30:00.000Z';
    const answerAt = '2026-12-08T06:15:00.000Z';
    const nowMs = Date.parse('2026-12-08T06:30:00.000Z');
    const clock: BlockClock = {
      answerMin: 45,
      escalateMin: 65,
      releaseMin: 90,
      escalateTo: 'OP',
      escalateLadder: ['OP'],
      sender: 'BLOCK-CLOCK',
    };

    const blocksFile = cellBlocksPath(root);
    mkdirSync(dirname(blocksFile), { recursive: true });
    writeFileSync(
      blocksFile,
      `${JSON.stringify({ op: 'block', version, cell, by: 'HAND-1', on: 'TC', at: blockAt, reason: 'awaiting coordinator reply' })}\n`,
    );

    const answersFile = blockAnswersPath(root);
    const answerRow: BlockAnswerRow = {
      op: 'answer',
      at: answerAt,
      version,
      cell,
      blockAt,
      on: 'TC',
      by: 'TC',
      pattern: 'manual-reply',
      action: 'proceed',
      auto: false,
      source: 'work-answer',
    };
    appendBlockAnswer(answersFile, answerRow);

    const openRows = openBlocksAllBoards(readCellBlockRows(blocksFile));
    const answers = readBlockAnswers(answersFile);
    const counts = countOpenBlocks(openRows, nowMs, clock);
    const line = openBlocksLine(counts);

    return {
      openRowsCount: openRows.length,
      answersCount: answers.length,
      counts,
      line,
      miscountedAsOpen: counts.total === 1 && answers.length === 1,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
