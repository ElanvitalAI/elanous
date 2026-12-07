// kit/work-pull/block-view — ASSIGN-SINGLE-WRITER-AT-DOOR (0.3.40 P0 · Claude OP 11-29): the ONE live view of the open
// `eln work block` rows of a board with the awaited seats' answers — read by `eln work next`, the space steward snapshot and
// `eln seat assign` (each door then applies kit/work-pull writerHold). The reply rule itself stays in work-next-cli
// (blockRepliesAtMs · LAND10-SUPPLY one-read form), loaded lazily (work-next-cli imports this module).
// 세 얼굴: 관측 = cell-blocks.jsonl ⊕ the mail store (read-only) · 판단 근거 = cell-block.ts blockState · 수복과 인계 = an
// unreadable ledger is «no blocks», an unreadable mail store «no answers» (every open block stays 'blocked').
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { defaultMsgStorePath, openMsgStoreReadOnly } from '../../msg/msg-store.js';
import { blockState, cellBlocksPath, openBlocks, readCellBlockRows, type CellBlockRow } from '../../steward/space/cell-block.js';
import { blockClockStage, livePullPolicy, type BlockClock, type BlockClockStage, type BlockResolve } from './index.js';
import { answerOf, answersByBlock, blockAnswerKey, appendBlockAnswer, blockAnswersPath, readBlockAnswerState, type BlockAnswerRow } from './block-answers.js';

/** ASSIGN-SINGLE-WRITER-AT-DOOR — the open `work block` rows of one board with the awaited seats' answers (mail ⊕ the
 *  board's cell-touch), read once on first use: the ONE block view `eln work next`, the space steward snapshot and
 *  `eln seat assign` share. Unreadable ledger → no blocks · unreadable mail store → no answers (every open block stays
 *  'blocked', the way a failed per-cell read did). */
export interface LiveBlockView {
  readonly open: ReadonlyMap<string, CellBlockRow>;
  /** When the awaited seat answered the cell's open block (epoch ms), or undefined. */
  answeredAt(cell: { readonly id: string; readonly updatedAt?: string; readonly updatedBy?: string }): number | undefined;
  /** cell-block.ts blockState for `seat` (undefined = no open block). */
  stateOf(cell: { readonly id: string; readonly updatedAt?: string; readonly updatedBy?: string }, seat: string, nowMs: number): ReturnType<typeof blockState> | undefined;
  /** WORK-BLOCK-CLOCK — the open block's stage on the clock (undefined = no open block). A `released` block no longer holds
   *  the cell: {@link LiveBlockView.stateOf} reads it as plain 'ready' for every seat. */
  clockOf(cell: { readonly id: string; readonly updatedAt?: string; readonly updatedBy?: string }, nowMs: number): BlockClockStage | undefined;
  /** BLOCK-CHURN-AT-DOOR ③ — the open block is a RE-block (the same hand blocked this cell before on this board) and the
   *  policy withholds the re-offer (`block.reoffer_after_reblock: false`): an answer sends the cell to the pool. */
  noReoffer(cellId: string): boolean;
}

/** BLOCK-CHURN-AT-DOOR ③ — cells whose open block row is a re-block: the hand that holds the open block wrote ≥ 2 block rows
 *  for that cell on `version` (a block · its answer · the same hand re-took it and blocked again — the 15-min re-offer loop). */
export function reblockedCells(rows: readonly CellBlockRow[], version: string): Set<string> {
  const open = openBlocks(rows, version);
  const out = new Set<string>();
  for (const [cell, block] of open) {
    const by = block.by.toUpperCase();
    if (rows.filter((r) => r.op === 'block' && r.version === version && r.cell === cell && r.by.toUpperCase() === by).length >= 2) out.add(cell);
  }
  return out;
}
/** `clock` = WORK-BLOCK-CLOCK (default: the live work-pull policy's `block.clock` · null = no clock). */
export function liveBlockView(version: string, ladder: { parentOf(seat: string): string }, resolve: readonly BlockResolve[], root: string = effectiveInstanceRoot(),
  clock: BlockClock | null = livePullPolicy().policy.blockClock, reofferAfterReblock: boolean = livePullPolicy().policy.reofferAfterReblock,
  judgeLanes?: () => Readonly<Record<string, string>> | null): LiveBlockView {
  let open: Map<string, CellBlockRow> = new Map();
  let reblocked = new Set<string>();
  try {
    const rows = readCellBlockRows(cellBlocksPath(root));
    open = openBlocks(rows, version);
    if (!reofferAfterReblock) reblocked = reblockedCells(rows, version);
  } catch { open = new Map(); }
  // BLOCK-AUTO-ANSWER ③ — answer rows bound to the block (steward auto answer · `eln work answer` · a persisted cell-touch):
  // an answer stays an answer whatever later changes the cell.
  let answers: Map<string, BlockAnswerRow> = new Map();
  try {
    const state = readBlockAnswerState(blockAnswersPath(root));
    answers = answersByBlock([...state.pendingReleases, ...state.answers]);
  } catch { answers = new Map(); }
  // Replies of ALL open blocks, read once on the first blocked cell (LAND10-SUPPLY · blockRepliesAtMs).
  let replied: Map<string, number | undefined> | null = null;
  const readReplies = (): Map<string, number | undefined> => {
    const { blockRepliesAtMs } = require('../../steward/space/work-next-cli.js') as typeof import('../../steward/space/work-next-cli.js');
    const queries: import('../../steward/space/work-next-cli.js').BlockReplyQuery[] = [];
    for (const [cell, block] of open) {
      try { queries.push({ cell, block, board: ladder.parentOf(block.by).toUpperCase() }); } catch { /* no board → that block stays open */ }
    }
    try {
      const store = openMsgStoreReadOnly(defaultMsgStorePath());
      try { return blockRepliesAtMs(store.db, queries, resolve); } finally { store.close(); }
    } catch { return new Map(); }
  };
  const answeredAt: LiveBlockView['answeredAt'] = (cell) => {
    const block = open.get(cell.id);
    if (!block) return undefined;
    const row = answerOf(answers, block);
    // A durable release intent stays blocked until its pool disposition finishes.
    if (row?.action === 'release' && row.releaseNotice) return undefined;
    if (row) { const t = Date.parse(row.at); if (Number.isFinite(t)) return t; }
    replied ??= readReplies();
    // cell-touch: the awaited seat changed the cell after the block (the board's updatedBy · no mail needed).
    const touched = resolve.includes('cell-touch') && (cell.updatedBy ?? '').split('/')[0]!.trim().toUpperCase() === block.on.toUpperCase()
      && (cell.updatedAt ?? '') > block.at ? Date.parse(cell.updatedAt!) : undefined;
    const at = [replied.get(cell.id), touched].filter((t): t is number => t !== undefined && Number.isFinite(t));
    // The first time a cell-touch answer is seen it becomes a ledger row — the next change to the cell cannot take it back.
    if (touched !== undefined && Number.isFinite(touched)) {
      try {
        const r: BlockAnswerRow = { op: 'answer', at: new Date(touched).toISOString(), version: block.version, cell: block.cell, blockAt: block.at,
          on: block.on, by: block.on, pattern: 'touch', action: 'answer', auto: false, source: 'cell-touch' };
        const put = appendBlockAnswer(blockAnswersPath(root), r);
        answers.set(blockAnswerKey(block.version, block.cell, block.at), put.row);
      } catch { /* fail-open: the cell-touch still answers this read */ }
    }
    return at.length ? Math.min(...at) : undefined;
  };
  let lanes: Readonly<Record<string, string>> | null | undefined;
  const awaitingJudge = (block: CellBlockRow): boolean => {
    if (block.on.toUpperCase() !== 'JUDGE-BUTLER') return false;
    if (lanes === undefined) {
      try {
        if (judgeLanes) lanes = judgeLanes();
        else {
          const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
          const { liveCellLanes } = require('../../steward/space/sources.js') as typeof import('../../steward/space/sources.js');
          const items = listChecklist(version).items;
          lanes = items.length ? liveCellLanes(version, items).cells : null;
        }
      } catch { lanes = null; }
    }
    return lanes === null || lanes[block.cell] === 'judge';
  };
  const clockOf: LiveBlockView['clockOf'] = (cell, nowMs) => {
    const block = open.get(cell.id);
    if (!block) return undefined;
    const stage = blockClockStage(block.at, nowMs, answeredAt(cell) !== undefined, clock);
    return stage === 'released' && awaitingJudge(block) ? 'unanswered' : stage;
  };
  return {
    open,
    answeredAt,
    clockOf,
    noReoffer: (cellId) => reblocked.has(cellId),
    stateOf: (cell, seat, nowMs) => {
      const block = open.get(cell.id);
      if (!block) return undefined;
      // WORK-BLOCK-CLOCK — nobody answered within release_min: the block no longer holds supply (the sweep writes the resume row).
      if (clockOf(cell, nowMs) === 'released') return 'ready';
      return blockState(block, seat, answeredAt(cell), nowMs, { noReoffer: reblocked.has(cell.id) });
    },
  };
}
