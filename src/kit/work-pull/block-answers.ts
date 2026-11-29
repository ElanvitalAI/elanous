// kit/work-pull · block answers — the answer to an `eln work block` is a LEDGER ROW bound to that block (BLOCK-AUTO-ANSWER ③ ·
// Claude OP 11-29 20:2x).
//
// S: OP answered blocks by changing the cell (cell-touch = «the board's updatedBy is the awaited seat, after the block»). When
//    the hand or another seat changed the cell again, updatedBy moved on and the block read «unanswered» again —
//    AUTOPSY-LAND-BASE-NOT-MAIN · OP-MAIN-TURN-DELEGATE-GUARD · SIM-EXPECT-APPROVE lost their answers.
// C: «who changed the cell last» is a fact about the cell, not about the block.
// A: one append-only ledger `<root>/steward/block-answers.jsonl`: {op:'answer', at, version, cell, blockAt, on, by, pattern,
//    action, auto, source, text?}. A row answers exactly the block whose `at` equals its `blockAt` (a re-block is a new block)
//    and stays an answer whatever happens to the cell after it. Writers: the mail steward's auto answer (auto: true), `eln
//    work answer` (OP's batch / manual answer), and the block view persisting an observed cell-touch the first time it sees it.
// 세 얼굴: 관측 = block-answers.jsonl ⊕ the steward report's blockAnswers KPI · 판단 근거 = blockAt identity · 수복과 인계 = an
// unreadable ledger is «no answer rows» (the mail/cell-touch rules still answer); a torn line is skipped.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type BlockAnswerAction = 'proceed' | 'release' | 'escalate' | 'answer';
export type BlockAnswerSource = 'steward:mail' | 'work-answer' | 'cell-touch' | 'block-door';

export interface BlockAnswerRow {
  readonly op: 'answer';
  /** When the answer was given. */
  readonly at: string;
  readonly version: string;
  readonly cell: string;
  /** The answered block's own `at` (cell-blocks.jsonl) — the block identity. */
  readonly blockAt: string;
  /** The awaited seat the answer is for. */
  readonly on: string;
  /** Who answered (OP · the steward address · the awaited seat by cell-touch). */
  readonly by: string;
  /** The answer pattern (steward-mail.yaml blockAnswer: A · B · C · D · manual · touch). */
  readonly pattern: string;
  readonly action: BlockAnswerAction;
  readonly auto: boolean;
  readonly source: BlockAnswerSource;
  readonly text?: string;
}

export const blockAnswersPath = (root: string): string => join(root, 'steward', 'block-answers.jsonl');

export function readBlockAnswers(path: string): BlockAnswerRow[] {
  if (!existsSync(path)) return [];
  const out: BlockAnswerRow[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as Partial<BlockAnswerRow>;
      if (r.op === 'answer' && typeof r.version === 'string' && typeof r.cell === 'string' && typeof r.blockAt === 'string' && typeof r.at === 'string') out.push(r as BlockAnswerRow);
    } catch { /* torn line */ }
  }
  return out;
}

/** The block identity key (version · cell · the block's own at). */
export const blockAnswerKey = (version: string, cell: string, blockAt: string): string => `${version}\u0000${cell}\u0000${blockAt}`;
const key = blockAnswerKey;

/** First answer row per block identity (version · cell · blockAt). Pure. */
export function answersByBlock(rows: readonly BlockAnswerRow[]): Map<string, BlockAnswerRow> {
  const out = new Map<string, BlockAnswerRow>();
  for (const r of rows) { const k = key(r.version, r.cell, r.blockAt); if (!out.has(k)) out.set(k, r); }
  return out;
}

/** The answer row of one block (or undefined). Pure over the map. */
export function answerOf(map: ReadonlyMap<string, BlockAnswerRow>, block: { readonly version: string; readonly cell: string; readonly at: string }): BlockAnswerRow | undefined {
  return map.get(key(block.version, block.cell, block.at));
}

/** Append one answer row unless that block already has one (idempotent by block identity). Returns the row that stands. */
export function appendBlockAnswer(path: string, row: BlockAnswerRow): { written: boolean; row: BlockAnswerRow } {
  const prior = answerOf(answersByBlock(readBlockAnswers(path)), { version: row.version, cell: row.cell, at: row.blockAt });
  if (prior) return { written: false, row: prior };
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(row)}\n`);
  return { written: true, row };
}
