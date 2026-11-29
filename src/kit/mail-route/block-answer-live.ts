// KIT mail-route · steward:mail block answers — live wiring (BLOCK-AUTO-ANSWER ②③). The pure table is block-answer.ts; this
// file reads the ledgers (cell-blocks.jsonl · the board · open PRs) and writes the answers (block-answers.jsonl · resume rows ·
// one mail per block). Three callers, one path: the block door (`eln work block`, at once), the steward tick (every 10 min, the
// blocks still open) and `eln work answer` (OP's batch: the same table by pattern, or a manual answer).
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { appendBlockAnswer, blockAnswersPath, readBlockAnswers } from '../work-pull/block-answers.js';
import { applyBlockAnswer, blockAnswerKpi, blockFacts, decideBlockAnswer, type Applied, type ApplyDeps, type BlockAnswerDecision, type BlockAnswerPolicy, type BlockFacts, type OpenBlock } from './block-answer.js';
import { PACKAGE_ROOT } from './system-senders.js';

/* eslint-disable @typescript-eslint/no-require-imports */
const req = <T>(m: string): T => require(m) as T;

/** The steward's mail address: graphs/triggers/steward-mail.yaml `loop.voice` (a declared system sender). */
export function stewardVoice(): string {
  try {
    const doc = parseYaml(readFileSync(join(PACKAGE_ROOT, 'graphs', 'triggers', 'steward-mail.yaml'), 'utf8')) as { loop?: { voice?: unknown } };
    const v = typeof doc?.loop?.voice === 'string' ? doc.loop.voice.trim().toUpperCase() : '';
    if (v) return v;
  } catch { /* below */ }
  return 'STEWARD-MAIL'; // the declared value (graphs/triggers/steward-mail.yaml) — used only when that file is unreadable
}

export function liveBlockAnswerPolicy(): BlockAnswerPolicy {
  const { readStewardMailPolicy } = req<typeof import('./steward-mail.js')>('./steward-mail.js');
  return readStewardMailPolicy().blockAnswer;
}

export interface LiveOpenBlock extends OpenBlock { readonly answered: boolean; readonly released: boolean }

/** Every open block on every board (cell-blocks.jsonl) with its answer state (the one block view · clock included). */
export function liveOpenBlocks(nowMs: number, root: string = effectiveInstanceRoot()): LiveOpenBlock[] {
  const { cellBlocksPath, readCellBlockRows, openBlocks } = req<typeof import('../../steward/space/cell-block.js')>('../../steward/space/cell-block.js');
  const { liveBlockView } = req<typeof import('../work-pull/block-view.js')>('../work-pull/block-view.js');
  const { livePullPolicy } = req<typeof import('../work-pull/index.js')>('../work-pull/index.js');
  const { loadFederationLadder } = req<typeof import('../../msg/hand-raise-ladder.js')>('../../msg/hand-raise-ladder.js');
  const { listChecklist } = req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js');
  const rows = readCellBlockRows(cellBlocksPath(root));
  const versions = [...new Set(rows.map((r) => r.version))];
  const ladder = loadFederationLadder();
  const pull = livePullPolicy().policy;
  const out: LiveOpenBlock[] = [];
  for (const v of versions) {
    const open = openBlocks(rows, v);
    if (!open.size) continue;
    const view = liveBlockView(v, { parentOf: (s) => ladder.parentOf(s) }, pull.blockResolve, root, pull.blockClock);
    let items: readonly { id: string; updatedAt?: string; updatedBy?: string }[] = [];
    try { items = listChecklist(v).items as typeof items; } catch { items = []; }
    for (const [cell, b] of open) {
      const c = items.find((i) => i.id === cell) ?? { id: cell };
      out.push({ version: v, cell, by: b.by, on: b.on, at: b.at, ...(b.kind ? { kind: b.kind } : {}), ...((b as { about?: string }).about ? { about: (b as { about?: string }).about } : {}),
        ...(b.reason ? { reason: b.reason } : {}), answered: view.answeredAt(c) !== undefined, released: view.clockOf(c, nowMs) === 'released' });
    }
  }
  return out;
}

/** Facts reader over the live board and open PRs (one PR read per call · unreadable PRs → none: fewer rules match). */
export function liveFactsReader(nowMs: number): (b: OpenBlock) => BlockFacts {
  const { listChecklist } = req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js');
  const { livePullPolicy } = req<typeof import('../work-pull/index.js')>('../work-pull/index.js');
  const { liveWorkNextContext } = req<typeof import('../work-pull/board-walk-live.js')>('../work-pull/board-walk-live.js');
  const { authorOfBranch } = req<typeof import('../../steward/space/model.js')>('../../steward/space/model.js');
  const pull = livePullPolicy().policy;
  const ctx = liveWorkNextContext(nowMs);
  let prs: Parameters<typeof blockFacts>[0]['prs'] | null = null;
  const readPrs = () => {
    if (prs) return prs;
    try { const known = ctx.knownSeats(); prs = ctx.openPrs().map((pr) => ({ ...pr, author: authorOfBranch(pr.branch, known) })); }
    catch { prs = []; }
    return prs;
  };
  type Cells = Parameters<typeof blockFacts>[0]['cells'];
  const boards = new Map<string, Cells>();
  const cellsOf = (v: string): Cells => {
    let c = boards.get(v);
    if (!c) { try { c = listChecklist(v).items as unknown as Cells; } catch { c = []; } boards.set(v, c); }
    return c;
  };
  return (b) => blockFacts({ block: b, cells: cellsOf(b.version), prs: readPrs(), nowMs, pull });
}

/** The live apply deps: answer rows · resume rows · mail through the msg store (idempotent by key). */
export function liveApplyDeps(now: Date, by: string, auto: boolean, source: 'steward:mail' | 'work-answer' | 'block-door', root: string = effectiveInstanceRoot()): ApplyDeps & { close(): void } {
  const { cellBlocksPath } = req<typeof import('../../steward/space/cell-block.js')>('../../steward/space/cell-block.js');
  const { MsgStore } = req<typeof import('../../msg/msg-store.js')>('../../msg/msg-store.js');
  let store: InstanceType<typeof MsgStore> | null = null;
  const voice = stewardVoice();
  return {
    now, voice,
    answer: (b, r) => {
      try {
        appendBlockAnswer(blockAnswersPath(root), { op: 'answer', at: now.toISOString(), version: b.version, cell: b.cell, blockAt: b.at, on: b.on.toUpperCase(),
          by, pattern: r.pattern, action: r.action, auto, source, text: r.text.slice(0, 600) });
        return true;
      } catch { return false; }
    },
    resume: (b, reason) => {
      try { appendFileSync(cellBlocksPath(root), `${JSON.stringify({ op: 'resume', at: now.toISOString(), version: b.version, cell: b.cell, by, on: b.on, reason })}\n`); return true; } catch { return false; }
    },
    post: (key, m) => {
      try { store ??= new MsgStore(); return store.appendWithProvenance({ from: voice, to: m.to, kind: m.kind, intent: m.intent as 'request', body: m.body, refs: m.refs }, key).id; } catch { return null; }
    },
    close: () => { try { store?.close(); } catch { /* closed */ } },
  };
}

export interface SweepOptions {
  /** Only blocks waiting on this seat (`eln work answer --to-me`). */
  readonly on?: string;
  /** Only this pattern (`--pattern`). */
  readonly pattern?: string;
  /** Only these cells. */
  readonly cells?: readonly string[];
  /** The listing of `eln work answer` (no args): decide and return, write nothing. */
  readonly listOnly?: boolean;
  /** The policy's answerFor is ignored (OP / TC answering their own blocks through `eln work answer`). */
  readonly anyRecipient?: boolean;
  readonly by?: string;
  readonly source?: 'steward:mail' | 'work-answer' | 'block-door';
  readonly now?: Date;
}

export interface SweepRow { readonly block: OpenBlock; readonly decision: BlockAnswerDecision; readonly written: boolean }

/** One sweep over the open, unanswered blocks (the steward tick · `eln work answer`). Fail-soft: a read failure = no rows. */
export function liveBlockAnswerSweep(opts: SweepOptions = {}): SweepRow[] {
  const now = opts.now ?? new Date();
  const policy0 = liveBlockAnswerPolicy();
  let blocks: LiveOpenBlock[];
  try { blocks = liveOpenBlocks(now.getTime()); } catch { return []; }
  const on = opts.on?.trim().toUpperCase();
  const pending = blocks.filter((b) => !b.answered && !b.released && (!on || b.on.toUpperCase() === on) && (!opts.cells?.length || opts.cells.includes(b.cell)));
  if (!pending.length) return [];
  const policy: BlockAnswerPolicy = opts.anyRecipient ? { ...policy0, answerFor: new Set(pending.map((b) => b.on.toUpperCase())) } : policy0;
  const facts = liveFactsReader(now.getTime());
  const deps = opts.listOnly ? null : liveApplyDeps(now, opts.by ?? stewardVoice(), (opts.source ?? 'steward:mail') !== 'work-answer', opts.source ?? 'steward:mail');
  const out: SweepRow[] = [];
  try {
    for (const b of pending) {
      let d: BlockAnswerDecision;
      try { d = decideBlockAnswer(b, facts(b), policy); } catch { continue; }
      if (opts.pattern && !(d.verdict === 'answer' && d.pattern === opts.pattern.toUpperCase())) continue;
      // A crown mail goes out once per block from the door/tick; a batch by pattern never re-mails it.
      if (opts.pattern && d.verdict !== 'answer') continue;
      const applied: Applied = deps ? applyBlockAnswer(b, d, deps) : { block: b, decision: d, written: false };
      out.push(applied);
    }
  } finally { deps?.close(); }
  const n = (f: (r: SweepRow) => boolean) => out.filter(f).length;
  try { debug.log('steward', 'steward.block.answer', { swept: pending.length, answered: n((r) => r.decision.verdict === 'answer' && r.written), crown: n((r) => r.decision.verdict === 'crown'), wait: n((r) => r.decision.verdict === 'wait'), listOnly: !!opts.listOnly }); } catch { /* fail-open */ }
  return out;
}

/** The block door: answer the block just written (`eln work block`) at once · null = not the steward's / no rule. */
export function answerAtBlockDoor(cell: string, version: string, now = new Date()): SweepRow | null {
  const rows = liveBlockAnswerSweep({ cells: [cell], source: 'block-door', now });
  return rows.find((r) => r.block.version === version) ?? null;
}

/** The KPI over the answer ledger (steward report). */
export function liveBlockAnswerKpi(nowMs: number, hours = 24): ReturnType<typeof blockAnswerKpi> {
  let rows: ReturnType<typeof readBlockAnswers> = [];
  try { rows = readBlockAnswers(blockAnswersPath(effectiveInstanceRoot())); } catch { rows = []; }
  return blockAnswerKpi(rows, nowMs, hours);
}

/** Does the cell's open block already carry an answer row? (record-only for its notices · fail = false). */
export function liveCellBlockAnswered(cell: string, root: string = effectiveInstanceRoot()): boolean {
  try {
    const { cellBlocksPath, readCellBlockRows } = req<typeof import('../../steward/space/cell-block.js')>('../../steward/space/cell-block.js');
    const rows = readCellBlockRows(cellBlocksPath(root)).filter((r) => r.cell === cell);
    const last = rows[rows.length - 1];
    if (!last) return false;
    if (last.op === 'resume') return true; // closed — its notices are stale news
    const answers = readBlockAnswers(blockAnswersPath(root));
    return answers.some((a) => a.cell === cell && a.version === last.version && a.blockAt === last.at);
  } catch { return false; }
}
/* eslint-enable @typescript-eslint/no-require-imports */
