// KIT mail-route · steward:mail block answers — live wiring (BLOCK-AUTO-ANSWER ②③). The pure table is block-answer.ts; this
// file reads the ledgers (cell-blocks.jsonl · the board · open PRs) and writes the answers (block-answers.jsonl · resume rows ·
// one mail per block). Three callers, one path: the block door (`eln work block`, at once), the steward tick (every 10 min, the
// blocks still open) and `eln work answer` (OP's batch: the same table by pattern, or a manual answer).
import { closeCellBlock, withCellBlockLedger } from '../work-pull/block-close.js';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { sshHostsWithRole } from '../../ssh/ssh-hosts.js';
import { answerOf, answersByBlock, appendBlockAnswer, blockAnswersPath, markBlockReleaseNotified, pendingBlockReleaseNotices, readBlockAnswers } from '../work-pull/block-answers.js';
import { applyBlockAnswer, blockAnswerKpi, blockFacts, decideBlockAnswer, finishBlockRelease, type Applied, type ApplyDeps, type BlockAnswerDecision, type BlockAnswerPolicy, type BlockFacts, type BlockPattern, type OpenBlock } from './block-answer.js';
import { PACKAGE_ROOT } from './system-senders.js';
import { blockRefIds, boardCanonLine, inferBlockAbout, runnerStatus, workWhoLines, type RunnerEvidence, type RunnerReceipt } from './runner-status.js';
import { readLargeJson } from '../large-json.js';

/* eslint-disable @typescript-eslint/no-require-imports */
const req = <T>(m: string): T => require(m) as T;

/** The steward's mail address: graphs/loop-agents/steward-mail/agent.yaml `identity.address` (OP-CHIEF-OF-STAFF · a declared system
 *  sender · was graphs/triggers/steward-mail.yaml `loop.voice` before the trigger became the agent's tick shim). */
export function stewardVoice(): string {
  try {
    const doc = parseYaml(readFileSync(join(PACKAGE_ROOT, 'graphs', 'loop-agents', 'steward-mail', 'agent.yaml'), 'utf8')) as { identity?: { address?: unknown } };
    const v = typeof doc?.identity?.address === 'string' ? doc.identity.address.trim().toUpperCase() : '';
    if (v) return v;
  } catch { /* below */ }
  return 'COS'; // the declared value (graphs/loop-agents/steward-mail/agent.yaml) — used only when that file is unreadable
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
  let answers: ReturnType<typeof answersByBlock>;
  try { answers = answersByBlock(pendingBlockReleaseNotices(blockAnswersPath(root))); } catch { answers = new Map(); }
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
        ...(b.reason ? { reason: b.reason } : {}), ...((b as { refs?: string[] }).refs?.length ? { refs: (b as { refs?: string[] }).refs } : {}),
        answered: !!answerOf(answers, b)?.releaseNotice || view.answeredAt(c) !== undefined, released: view.clockOf(c, nowMs) === 'released' });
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
  const policy = liveBlockAnswerPolicy();
  const lookups = liveLookups(nowMs, pull);
  return (b) => {
    const cells = cellsOf(b.version);
    const lookupId = policy.lookups[(b.about ?? '').trim().toLowerCase()];
    // A failed lookup is null (facts.runner 'unknown' → no E rule answers) · no lookup for the topic = undefined.
    let lookup: { state?: 'none' | 'live' | 'stale'; line: string } | null | undefined;
    if (lookupId) { try { lookup = lookups(lookupId, b, cells as unknown as LookupCell[], readPrs()); } catch { lookup = null; } }
    const pregateHosts = sshHostsWithRole('pregate').map((host) => host.name);
    return blockFacts({ block: b, cells, prs: readPrs(), nowMs, pull, pregateHosts, ...(lookup !== undefined ? { lookup } : {}) });
  };
}

/**
 * `eln work who <cell>` (QA-WRITER-STATE-DOOR · 11-30 qa-retro: 1,355 of 2,439 questions in 24 h were «who writes this cell now ·
 * HEAD · where is the raw output · may I take over»): the same lookup the E answer uses (the board's writer · open PRs · land ledger ·
 * PREGATE-GREEN · `--ref run:`) — one door for the hand and for the run doctor's answer. No new store.
 */
export function liveWorkWho(cell: string, opts: { version: string; by?: string; refs?: readonly string[]; nowMs?: number }): { lines: string[]; state: string; ev: RunnerEvidence | null } {
  const nowMs = opts.nowMs ?? Date.now();
  const { listChecklist } = req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js');
  const { livePullPolicy } = req<typeof import('../work-pull/index.js')>('../work-pull/index.js');
  const { liveWorkNextContext } = req<typeof import('../work-pull/board-walk-live.js')>('../work-pull/board-walk-live.js');
  const pull = livePullPolicy().policy;
  let cells: LookupCell[] = [];
  try { cells = listChecklist(opts.version).items as unknown as LookupCell[]; } catch { cells = []; }
  let prs: Parameters<typeof blockFacts>[0]['prs'] = [];
  try { prs = liveWorkNextContext(nowMs).openPrs(); } catch { prs = []; }
  const block: OpenBlock = { version: opts.version, cell, by: (opts.by ?? '').toUpperCase(), on: '', at: new Date(nowMs).toISOString(), ...(opts.refs?.length ? { refs: opts.refs } : {}) };
  const r = liveLookups(nowMs, pull)('runner-status', block, cells, prs);
  if (!r?.ev) return { lines: [`${cell} (${opts.version}) — 조회 실패(원장 읽기 불가) · 칸 근거와 eln work answer 로`], state: 'unknown', ev: null };
  return { lines: workWhoLines(cell, opts.version, r.ev, { state: r.state ?? 'none', line: r.line }, nowMs, liveBlockAnswerPolicy().successor), state: r.state ?? 'none', ev: r.ev };
}

/** The block door's --about when the hand named none (policy blockAnswer.inferAbout) · '' = leave it unset. Fail-soft. */
export function liveInferBlockAbout(cell: string, version: string, seat: string, kind: string): string {
  try {
    const policy = liveBlockAnswerPolicy();
    if (!policy.inferAbout.kinds.size) return '';
    const { listChecklist } = req<typeof import('../../release-loop/checklist.js')>('../../release-loop/checklist.js');
    const { liveWorkNextContext } = req<typeof import('../work-pull/board-walk-live.js')>('../work-pull/board-walk-live.js');
    const { prCellIds } = req<typeof import('../cell-busy/index.js')>('../cell-busy/index.js');
    const c = (listChecklist(version).items as unknown as LookupCell[]).find((x) => x.id === cell);
    const otherWriter = !!c?.writer && c.writer.seat.trim().toUpperCase() !== seat.trim().toUpperCase();
    let cellPr = false;
    // SHARED-LOOKUP: the shared matcher (branch · title · body · pr.cell) or the fleet conductor's in-flight goal pr —
    // the assignment door sees the same sources as work next and the who door, not a title-only one.
    if (!otherWriter) {
      try { cellPr = liveWorkNextContext(Date.now()).openPrs().some((pr) => prCellIds(pr).has(cell)); } catch { cellPr = false; }
      if (!cellPr) cellPr = conductorPrsFor(cell, version).length > 0;
    }
    return inferBlockAbout({ kind, about: '', otherWriter, cellPr }, policy.inferAbout);
  } catch { return ''; }
}

/** CELL-PR-LINK-READ-BY-ASSIGN-REST-SHARED-LOOKUP — the fleet conductor's in-flight goal pr for a cell (the ledger row's
 *  `pr`): one shared fleet goal.pr source for the who door's evidence PRs and the block door's --about inference, the
 *  same one work next reads. Fail-soft (unreadable/absent = no rows). */
function conductorPrsFor(cell: string, version: string): number[] {
  try {
    const { conductorGoalPrsInFlight } = req<typeof import('../cell-busy/index.js')>('../cell-busy/index.js');
    const file = join(effectiveInstanceRoot(), 'loop-agents', 'fleet-conductor', 'ledger.json');
    return existsSync(file) ? (conductorGoalPrsInFlight(readLargeJson(file), version).get(cell) ?? []) : [];
  } catch { return []; }
}

type LookupCell = { readonly id: string; readonly status: string; readonly owner?: string; readonly writer?: { readonly seat: string; readonly at: string } };

/** BLOCK-ANSWER-RUNNER-STATUS — the live lookups (E runner-status · F board-canon) over the run doctor's ledgers. Every source
 *  is fail-soft (unreadable = not counted · the line names only what was read). */
function liveLookups(nowMs: number, pull: { writerLeaseMin: number; doorPrHoldMin: number }) {
  const { pregateGreenDir } = req<typeof import('../../commitment/pregate-receipt-dir.js')>('../../commitment/pregate-receipt-dir.js');
  const { prCellIds } = req<typeof import('../cell-busy/index.js')>('../cell-busy/index.js');
  let receiptNames: string[] | null = null;
  const receiptsFor = (pr: number): RunnerReceipt[] => {
    const dir = pregateGreenDir();
    try { receiptNames ??= readdirSync(dir); } catch { receiptNames = []; }
    const out: RunnerReceipt[] = [];
    for (const name of receiptNames.filter((n) => n.startsWith(`${pr}-`))) {
      const parts = name.split('-');
      if (parts.length < 3 || Number(parts[0]) !== pr) continue;
      let status = '?'; let head = parts[1]!; let host = parts[2]!; let atMs = 0;
      try { atMs = statSync(join(dir, name)).mtimeMs; } catch { continue; }
      try {
        const j = JSON.parse(readFileSync(join(dir, name, 'SUMMARY.json'), 'utf8')) as Record<string, unknown>;
        if (typeof j.status === 'string') status = j.status;
        if (typeof j.head === 'string') head = j.head;
        if (typeof j.host === 'string') host = j.host;
      } catch { /* the name still carries pr/head/host */ }
      out.push({ pr, head, host, dir: join(dir, name), status, atMs });
    }
    return out;
  };
  let landRows: Array<{ pr: number; at: string; head: string; event: string; synthetic?: boolean }> | null = null;
  const landedFor = (prs: readonly number[]) => {
    if (landRows === null) {
      try {
        const { elanousStateRoot } = req<typeof import('../../autopilot/state-paths.js')>('../../autopilot/state-paths.js');
        landRows = req<typeof import('../../land-graph/land-graph.js')>('../../land-graph/land-graph.js').readLedger(elanousStateRoot()) as unknown as typeof landRows;
      } catch { landRows = []; }
    }
    return (landRows ?? []).filter((r) => r.event === 'landed' && !r.synthetic && prs.includes(r.pr)).map((r) => ({ pr: r.pr, at: r.at, head: r.head }));
  };
  const runFor = (id: string) => {
    try {
      const { runLedgerDir } = req<typeof import('../../self-implement/run-ledger-paths.js')>('../../self-implement/run-ledger-paths.js');
      const { summarizeRunLedger } = req<typeof import('../../loop-agent/bodies/run-lifecycle-shared.js')>('../../loop-agent/bodies/run-lifecycle-shared.js');
      const path = join(runLedgerDir(), `${id}.jsonl`);
      const s = summarizeRunLedger(id, readFileSync(path, 'utf8'));
      return s ? [{ runId: id, lastAt: s.lastAt, terminal: s.terminal?.cls ?? null, path }] : [];
    } catch { return []; }
  };
  // SHARED-LOOKUP: the fleet conductor's in-flight goal pr for this cell (fleet goal.pr, the shared module-level source)
  // joins the who door's evidence PR numbers.
  return (id: string, b: OpenBlock, cells: readonly LookupCell[], prs: Parameters<typeof blockFacts>[0]['prs']): { state?: 'none' | 'live' | 'stale'; line: string; ev?: RunnerEvidence } | null => {
    if (id === 'runner-status') {
      const refs = blockRefIds(b.refs);
      // SHARED-LOOKUP: the matcher work next uses (branch · title head · (CELL) · body 칸: · the pr's cell field), not a
      // title-only one — plus the fleet conductor's in-flight goal pr for this cell (fleet goal.pr), so a branch-only or
      // body-only PR still answers «who writes this cell» instead of a false «none».
      const named = prs.filter((pr) => prCellIds(pr).has(b.cell) || refs.prs.includes(pr.number));
      const prNums = [...new Set([...refs.prs, ...named.map((pr) => pr.number), ...conductorPrsFor(b.cell, b.version)])];
      const cell = cells.find((c) => c.id === b.cell);
      const writer = cell?.writer && cell.writer.seat.trim().toUpperCase() !== b.by.trim().toUpperCase() ? cell.writer : null;
      const ev: RunnerEvidence = {
        prs: named.map((pr) => ({ number: pr.number, branch: pr.branch, updatedAt: pr.updatedAt, ...(pr.draft ? { draft: true } : {}) })),
        landed: landedFor(prNums), receipts: prNums.flatMap(receiptsFor), runs: refs.runs.flatMap(runFor), writer,
      };
      return { ...runnerStatus(ev, nowMs, { leaseMin: pull.writerLeaseMin, prHoldMin: pull.doorPrHoldMin }), ev };
    }
    if (id === 'board-canon') {
      const { activeBoardVersion } = req<typeof import('../../ops-dashboard/current-version.js')>('../../ops-dashboard/current-version.js');
      const active = activeBoardVersion();
      const cell = cells.find((c) => c.id === b.cell) ?? null;
      return { line: boardCanonLine({ active, blockVersion: b.version, cellId: b.cell, cell }) };
    }
    return null;
  };
}

/** The live apply deps: answer rows · resume rows · mail through the msg store (idempotent by key). */
export function liveApplyDeps(now: Date, by: string, auto: boolean, source: 'steward:mail' | 'work-answer' | 'block-door', root: string = effectiveInstanceRoot()): ApplyDeps & { close(): void } {
  const { cellBlocksPath, openBlocks, readCellBlockRows } = req<typeof import('../../steward/space/cell-block.js')>('../../steward/space/cell-block.js');
  const { MsgStore } = req<typeof import('../../msg/msg-store.js')>('../../msg/msg-store.js');
  let store: InstanceType<typeof MsgStore> | null = null;
  const voice = stewardVoice();
  const answerPath = blockAnswersPath(root);
  const blockPath = cellBlocksPath(root);
  return {
    now, voice,
    answer: (b, r) => {
      try {
        const text = r.text.slice(0, 600);
        const record = () => appendBlockAnswer(answerPath, { op: 'answer', at: now.toISOString(), version: b.version, cell: b.cell, blockAt: b.at, on: b.on.toUpperCase(),
          by, pattern: r.pattern, action: r.action, auto, source, text, ...(r.releaseNotice ? { releaseNotice: r.releaseNotice } : {}) }).row;
        if (!r.releaseNotice) return record().action !== 'release';
        return withCellBlockLedger(blockPath, () => {
          if (openBlocks(readCellBlockRows(blockPath), b.version).get(b.cell)?.at !== b.at) return false;
          const row = record();
          return row.action === 'release' && row.pattern === r.pattern && row.releaseNotice?.body === r.releaseNotice?.body
            && row.releaseNotice?.to === r.releaseNotice?.to && row.releaseNotice?.voice === r.releaseNotice?.voice;
        });
      } catch { return false; }
    },
    resume: (b, reason, actor) => closeCellBlock(blockPath, {
      disposition: 'pool',
      blockAt: b.at,
      row: { op: 'resume', at: now.toISOString(), version: b.version, cell: b.cell, by: actor ?? by, on: b.on, reason, closeStatus: 'closed-answered' },
    }),
    post: (key, m) => {
      try { store ??= new MsgStore(); return store.appendWithProvenance({ from: m.from ?? voice, to: m.to, kind: m.kind, intent: m.intent as 'request', body: m.body, refs: m.refs }, key).id; } catch { return null; }
    },
    markReleaseNotified: (block) => {
      try { markBlockReleaseNotified(answerPath, block); return true; } catch { return false; }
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

/** Replay durable answers independently of whether the original block is still open. */
export function retryBlockReleaseNotices(root: string, deps: ApplyDeps, accepts: (block: OpenBlock, pattern: string) => boolean): Applied[] {
  let pending: ReturnType<typeof pendingBlockReleaseNotices>;
  try { pending = pendingBlockReleaseNotices(blockAnswersPath(root)); } catch { return []; }
  const replayed: Applied[] = [];
  for (const row of pending) {
    if (!row.releaseNotice) continue;
    const { to: by, rule, voice } = row.releaseNotice;
    const block = { version: row.version, cell: row.cell, at: row.blockAt, on: row.on, by };
    if (!accepts(block, row.pattern)) continue;
    const decision = { verdict: 'answer', pattern: row.pattern as BlockPattern | 'manual', action: 'release', text: row.text ?? '', rule: rule ?? -1, voice } as const;
    replayed.push({ block, decision, written: finishBlockRelease(block, row.pattern, row.releaseNotice, deps, row.by) });
  }
  return replayed;
}

/** One sweep over the open, unanswered blocks (the steward tick · `eln work answer`). Fail-soft: a read failure = no rows. */
export function liveBlockAnswerSweep(opts: SweepOptions = {}): SweepRow[] {
  const now = opts.now ?? new Date();
  const root = effectiveInstanceRoot();
  const policy0 = liveBlockAnswerPolicy();
  let blocks: LiveOpenBlock[];
  try { blocks = liveOpenBlocks(now.getTime(), root); } catch { blocks = []; }
  const on = opts.on?.trim().toUpperCase();
  const matches = (b: OpenBlock): boolean => (!on || b.on.toUpperCase() === on) && (!opts.cells?.length || opts.cells.includes(b.cell));
  const pending = blocks.filter((b) => !b.answered && !b.released && matches(b));
  if (!pending.length && opts.listOnly) return [];
  const policy: BlockAnswerPolicy = opts.anyRecipient ? { ...policy0, answerFor: new Set(pending.map((b) => b.on.toUpperCase())) } : policy0;
  const deps = opts.listOnly ? null : liveApplyDeps(now, opts.by ?? stewardVoice(), (opts.source ?? 'steward:mail') !== 'work-answer', opts.source ?? 'steward:mail', root);
  const out: SweepRow[] = [];
  try {
    if (deps) out.push(...retryBlockReleaseNotices(root, deps, (block, pattern) => matches(block) && (!opts.pattern || pattern === opts.pattern.toUpperCase())));
    if (!pending.length) return out;
    const facts = liveFactsReader(now.getTime());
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
