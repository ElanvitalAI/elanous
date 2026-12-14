// fed-state · WORK-BLOCK-CLOCK (0.3.40 P0 · Claude OP 11-29 16:4x SUPPLY-UNBLOCK) — an unanswered `eln work block` does not
// hold supply.
//
// S: 16 hands, `eln work next` «일감 0» on 0.3.40~0.4.5. The real wall was ~240 open block rows (cell-blocks.jsonl · TC 143 ·
//    JUD 15) with no clock — a block closes only on an answer about the cell, and nobody answered — while work-next.jsonl
//    skipped named needs-spec only.
// C: the block rule had an answer path and no time path; nobody owned «an awaited seat that never answers».
// Q: who sees an unanswered block, and when does the cell come back without the answer?
// A: graphs/policies/work-pull.yaml `block.clock` (numbers only there) on every open, unanswered block:
//      ≥ answer_min   → a case (cases/block-unanswered.jsonl · kit/case-ledger) owned by the awaited seat when it is a
//                       coordinator, else by its coordinator · one notice mail (idempotent by provenance key)
//      ≥ escalate_min → the case climbs ONCE up escalate_to (OP → CLAUDE-OP) — the same path as land-refusal / waiting-on-missing-party
//                       · BLOCK-CHURN-AT-DOOR ④: to the first rung that is not the case owner (a block awaiting OP is OP's
//                       case — «climb to OP» was a dead end for 107 blocks); no rung above the owner = no climb mail
//                       · BLOCK-ANSWER-RUNNER-STATUS ③ (대표 11-30 09:2x «BRD 3 블록이 왜 OP 에게 안 갔나»): the climbs ride ONE
//                       decision card per climb target per window («주인 TC 가 65분+ 무응답 블록 3건») — kind decision = the
//                       router's wake-now «decision» = COS door tier ② (important · the 15-min card OP reads). Before, the
//                       climb rode the routine notice digest (COS tier ③) and nobody saw it.
//      ≥ release_min  → released: a resume row (by = the clock sender · reason clock-release) · one evidence line on the cell
//                       · the case resolves «released by clock». The doors (kit/work-pull/block-view) already read a block
//                       past release_min as released, so a missed sweep never holds a cell.
//    An answered or closed block resolves its case.
// 세 얼굴: 관측 = cases/block-unanswered.jsonl ⊕ the resume row ⊕ the cell evidence line ⊕ `eln fed snapshot` open-block
// line · 판단 근거 = block.at vs the clock (kit/work-pull blockClockStage) ⊕ the reply rule (block-view answeredAt) ·
// 수복과 인계 = notice → the awaited coordinator · climb → OP · release → the pool.
import { blockClockStage, climbTarget, type BlockClock } from '../kit/work-pull/index.js';
import { moveCase, openCase, openCases, overdueCases, readCases } from '../kit/case-ledger/index.js';
import {
  buildResumeBlockRow,
  normalizeBlockQuestionCause,
  normalizeBlockQuestionTarget,
  normalizeDecisionOwner,
  type BlockCloseStatus,
  type BlockQuestionCause,
} from '../kit/work-pull/block-question.js';
import { closeCellBlock } from '../kit/work-pull/block-close.js';
import { debug } from '../debug/log.js';

export const BLOCK_CLOCK_CASE_DOMAIN = 'block-unanswered';

/** Structured metadata passed when the clock closes or releases a block row (QA-BLOCK-QUESTION-STRUCTURED). */
export interface BlockReleaseMeta {
  readonly closeStatus: BlockCloseStatus;
  readonly cause: BlockQuestionCause;
  readonly dependsOn: string;
  readonly decisionOwner: string;
}

/** One open block as the sweep sees it (cell-blocks.jsonl row ⊕ whether the awaited seat answered). */
export interface OpenBlockIn {
  readonly version: string; readonly cell: string; readonly by: string; readonly on: string; readonly at: string; readonly reason?: string; readonly answered: boolean;
  /** BLOCK-CLOCK-CLOSE-ANSWERED — when the awaited seat answered (epoch ms) · undefined = not answered / unknown. */
  readonly answeredAtMs?: number;
  /** BLOCK-CLOCK-CLOSE-ANSWERED — the cell is green/done or gone from its (readable) board: the block holds nothing. */
  readonly cellClosed?: boolean;
  /** A merged, evidence-ready cell is waiting for judge, not available hand supply. */
  readonly awaitingJudge?: boolean;
  /** QA-BLOCK-QUESTION-STRUCTURED — structured cause · dependency target · decision owner (legacy absent → 'unknown'). */
  readonly cause?: BlockQuestionCause;
  readonly dependsOn?: string;
  readonly decisionOwner?: string;
}

/** Keep judge-bound blocks when classification is unavailable; do not protect ordinary supply. */
export function isAwaitingJudge(block: Pick<OpenBlockIn, 'on' | 'cell'>, lanes: Readonly<Record<string, string>> | null): boolean {
  return block.on.toUpperCase() === 'JUDGE-BUTLER' && (lanes === null || lanes[block.cell] === 'judge');
}

export interface BlockClockDeps {
  readonly stateRoot: string;
  readonly now: Date;
  readonly clock: BlockClock;
  /** Does this seat hold coordinator authority (ladder × work-pull coordinator_depths)? */
  readonly isCoordinator: (seat: string) => boolean;
  /** The seat's coordinator (federation ladder) · null = unknown → escalate_to. */
  readonly coordinatorOf: (seat: string) => string | null;
  /** One mail, idempotent by key · returns the row id or null. `meta` = a climb's structured facts (the decision card reads it). */
  readonly post: (key: string, to: string, body: string, meta?: ClimbMeta) => number | null;
  /** Close the block row (op: resume) · false = not written (the sweep retries next tick). */
  readonly release: (b: OpenBlockIn, reason: string, meta?: BlockReleaseMeta) => boolean;
  /** One evidence line on the cell (idempotent on the exact line) · false = not written. */
  readonly note: (b: OpenBlockIn, line: string) => boolean;
}

/** `closed` = rows closed without the clock: answered ≥ release_min ago, or the cell is closed/gone (BLOCK-CLOCK-CLOSE-ANSWERED). */
export interface BlockClockResult { readonly opened: string[]; readonly escalated: string[]; readonly released: string[]; readonly resolved: string[]; readonly closed: string[] }

const up = (s: string | null | undefined): string => (s ?? '').trim().toUpperCase();
/** A re-block after a release is a new case (the block's own `at` is in the id). */
export const blockCaseId = (b: Pick<OpenBlockIn, 'version' | 'cell' | 'at'>): string => `block:${b.version}:${b.cell}:${b.at}`;
const ageMin = (b: OpenBlockIn, now: Date): number => Math.floor((now.getTime() - Date.parse(b.at)) / 60_000);

/** Who answers for the awaited seat: the seat itself when it is a coordinator (TC · JUD · OP), else its coordinator. */
export function blockCaseOwner(on: string, deps: Pick<BlockClockDeps, 'isCoordinator' | 'coordinatorOf' | 'clock'>): string {
  const seat = up(on);
  if (seat && deps.isCoordinator(seat)) return seat;
  return up(deps.coordinatorOf(seat)) || deps.clock.escalateTo;
}

/** The one evidence line a released cell gets (literal shape: sims and the board read it as is). */
export const releaseLine = (b: OpenBlockIn, now: Date, clock: BlockClock): string =>
  `[block-clock ${now.toISOString().slice(0, 16)}Z] blocked-on ${up(b.on)} since ${b.at} · ${ageMin(b, now)}m unanswered (≥${clock.releaseMin}m) → released to the pool (parked by ${up(b.by)})`;

/** Sweep every open block against the clock (see the module head). */
export function syncBlockClock(blocks: readonly OpenBlockIn[], deps: BlockClockDeps): BlockClockResult {
  const { clock, now, stateRoot } = deps;
  const res: BlockClockResult = { opened: [], escalated: [], released: [], resolved: [], closed: [] };
  const before = new Map(readCases(stateRoot, BLOCK_CLOCK_CASE_DOMAIN).map((c) => [c.id, c] as const));
  const live = new Set<string>();
  const metaOf = (b: OpenBlockIn, closeStatus: BlockCloseStatus): BlockReleaseMeta => ({
    closeStatus,
    cause: normalizeBlockQuestionCause(b.cause),
    dependsOn: normalizeBlockQuestionTarget(b.dependsOn),
    decisionOwner: normalizeDecisionOwner(b.decisionOwner),
  });
  for (const b of blocks) {
    // BLOCK-CLOCK-CLOSE-ANSWERED (ops 11-29 20:2x: 242 open rows, 80 of them ≥90m but ANSWERED — answered rows never closed,
    // so «open blocks» never fell): a block on a closed/gone cell closes now · an answered block closes release_min after the
    // answer (its last holder kept the re-offer that long). Rows only — the doors already treat both as not holding.
    const answeredFor = b.answered && b.answeredAtMs !== undefined ? (now.getTime() - b.answeredAtMs) / 60_000 : -1;
    const closeWhy = b.cellClosed ? 'cell-closed' : answeredFor >= clock.releaseMin ? 'answered-close' : null;
    if (closeWhy) {
      const closeStatus: BlockCloseStatus = closeWhy === 'answered-close' || b.answered ? 'closed-answered' : 'closed-unanswered';
      if (deps.release(b, closeWhy, metaOf(b, closeStatus))) res.closed.push(blockCaseId(b));
      continue;
    }
    const stage = blockClockStage(b.at, now.getTime(), b.answered, clock);
    if (stage === 'fresh') continue;
    const id = blockCaseId(b);
    const decider = normalizeDecisionOwner(b.decisionOwner);
    const owner = blockCaseOwner(decider !== 'unknown' ? decider : b.on, deps);
    const prev = before.get(id);
    if (stage === 'released' && prev?.state === 'resolved') continue; // idempotent: already released for this exact block timestamp
    const subject = `${b.cell} (${b.version}) blocked on ${up(b.on)} by ${up(b.by)}`;
    if (!prev || prev.state === 'resolved') {
      const c = openCase(stateRoot, { domain: BLOCK_CLOCK_CASE_DOMAIN, id, subject, owner, slaMin: clock.escalateMin - clock.answerMin, by: clock.sender,
        why: `unanswered ${ageMin(b, now)}m (≥${clock.answerMin}m) · ${(b.reason ?? '').slice(0, 160)}`, refs: [`cell:${b.cell}`, `blocked-on:${up(b.on)}`] }, now);
      if (c && stage === 'unanswered') {
        res.opened.push(id);
        deps.post(`${BLOCK_CLOCK_CASE_DOMAIN}:${id}:notice`, owner,
          `[block 무응답 · ${clock.answerMin}분] ${subject} — ${b.reason ?? ''}. ${owner} 조치: 칸에 답한다(우편 refs cell:${b.cell} 또는 칸 갱신). ${clock.escalateMin}분이면 ${climbTarget(owner, clock.escalateLadder) ?? owner} 로 오르고, ${clock.releaseMin}분이면 block 은 풀리고 칸은 풀로 간다.`);
      }
    }
    if (stage === 'released' && !b.awaitingJudge) {
      if (!deps.release(b, 'clock-release', metaOf(b, 'closed-unanswered'))) { live.add(id); continue; }
      deps.note(b, releaseLine(b, now, clock));
      res.released.push(id);
      if (moveCase(stateRoot, BLOCK_CLOCK_CASE_DOMAIN, id, 'resolved', { by: clock.sender, why: `released by clock after ${ageMin(b, now)}m unanswered` }, now)) res.resolved.push(id);
      continue;
    }
    live.add(id);
  }
  // An open (or escalated) case whose block is gone or answered resolves.
  for (const c of readCases(stateRoot, BLOCK_CLOCK_CASE_DOMAIN)) {
    if (c.state === 'resolved' || live.has(c.id) || res.released.includes(c.id)) continue;
    if (moveCase(stateRoot, BLOCK_CLOCK_CASE_DOMAIN, c.id, 'resolved', { by: clock.sender, why: 'the block was answered or closed' }, now)) res.resolved.push(c.id);
  }
  // Past the case SLA (escalate_min since the block): climb once — to the first ladder rung that is not the owner.
  const blockOf = new Map(blocks.map((b) => [blockCaseId(b), b] as const));
  for (const c of overdueCases(openCases(readCases(stateRoot, BLOCK_CLOCK_CASE_DOMAIN)), now)) {
    if (!live.has(c.id)) continue;
    const to = climbTarget(c.owner, clock.escalateLadder);
    if (!moveCase(stateRoot, BLOCK_CLOCK_CASE_DOMAIN, c.id, 'escalated', { by: clock.sender, why: `owner ${c.owner} did not answer within ${clock.escalateMin}m of the block${to ? ` → ${to}` : ' · no rung above the owner'}` }, now)) continue;
    res.escalated.push(c.id);
    if (to) {
      const b = blockOf.get(c.id);
      deps.post(`${BLOCK_CLOCK_CASE_DOMAIN}:${c.id}:escalated`, to,
        `[block 무응답 상향 · ${clock.escalateMin}분] ${c.subject} — 지명 책임자 ${c.owner} 무응답. ${clock.releaseMin}분이면 block 자동 해제 · 칸은 풀로.`,
        b ? { owner: up(c.owner), cell: b.cell, version: b.version, by: up(b.by), on: up(b.on), ageMin: ageMin(b, now) } : undefined);
    }
  }
  return res;
}

/** Every open block on every board (cell-blocks.jsonl · per version, the latest block row no resume closed). */
export function openBlocksAllBoards(
  rows: readonly { op: string; version: string; cell: string; by: string; on: string; at: string; reason?: string; kind?: string; cause?: BlockQuestionCause; dependsOn?: string; decisionOwner?: string; refs?: readonly string[]; mailId?: number }[],
): Array<{ version: string; cell: string; by: string; on: string; at: string; reason?: string; kind?: string; cause?: BlockQuestionCause; dependsOn?: string; decisionOwner?: string; refs?: readonly string[]; mailId?: number }> {
  const open = new Map<string, { version: string; cell: string; by: string; on: string; at: string; reason?: string; kind?: string; cause?: BlockQuestionCause; dependsOn?: string; decisionOwner?: string; refs?: readonly string[]; mailId?: number }>();
  for (const r of rows) {
    const k = `${r.version}\u0000${r.cell}`;
    if (r.op === 'block') {
      open.set(k, {
        version: r.version,
        cell: r.cell,
        by: r.by,
        on: r.on,
        at: r.at,
        ...(r.reason ? { reason: r.reason } : {}),
        ...(r.kind ? { kind: r.kind } : {}),
        ...(r.cause ? { cause: r.cause } : {}),
        ...(r.dependsOn ? { dependsOn: r.dependsOn } : {}),
        ...(r.decisionOwner ? { decisionOwner: r.decisionOwner } : {}),
        ...(r.refs ? { refs: r.refs } : {}),
        ...(r.mailId !== undefined ? { mailId: r.mailId } : {}),
      });
    } else open.delete(k);
  }
  return [...open.values()];
}

/** WORK-BLOCK-CLOCK ③ — unanswered open blocks by awaited seat; answered open blocks await a separate close. */
export interface OpenBlockCounts { readonly total: number; readonly answeredAwaitingClose: number; readonly byOn: Readonly<Record<string, number>>; readonly pastAnswerMin: number; readonly answerMin: number | null }
export function countOpenBlocks(blocks: readonly { on: string; at: string; answeredAtMs?: number }[], nowMs: number, clock: BlockClock | null): OpenBlockCounts {
  const byOn: Record<string, number> = {};
  let past = 0;
  let answeredAwaitingClose = 0;
  let total = 0;
  for (const b of blocks) {
    // block-view's answeredAt is for this open block, never for an earlier block on the cell.
    if (b.answeredAtMs !== undefined && Number.isFinite(b.answeredAtMs) && b.answeredAtMs >= Date.parse(b.at)) {
      answeredAwaitingClose += 1;
      continue;
    }
    total += 1;
    byOn[up(b.on) || '?'] = (byOn[up(b.on) || '?'] ?? 0) + 1;
    if (blockClockStage(b.at, nowMs, false, clock) !== 'fresh') past += 1;
  }
  return { total, answeredAwaitingClose, byOn, pastAnswerMin: past, answerMin: clock?.answerMin ?? null };
}

/** The one line (fed snapshot ⊕ OP world): «open blocks 197: TC 143 · OP 39 · JUD 15 (≥45m unanswered 180)». */
export function openBlocksLine(c: OpenBlockCounts, top = 6): string {
  const parts = Object.entries(c.byOn).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top).map(([on, n]) => `${on} ${n}`);
  return `open blocks ${c.total}${parts.length ? `: ${parts.join(' · ')}` : ''}${c.answerMin !== null ? ` (≥${c.answerMin}m old ${c.pastAnswerMin})` : ''}`;
}

/** Persist clock dispositions through the checklist and block ledger. */
export function blockClockRelease(path: string, now: Date, sender: string): BlockClockDeps['release'] {
  return (block, reason, meta) => closeCellBlock(path, {
    disposition: reason === 'clock-release' ? 'pool' : 'close-only',
    blockAt: block.at,
    row: buildResumeBlockRow(block, {
      at: now.toISOString(),
      by: sender,
      reason,
      closeStatus: meta?.closeStatus ?? (reason === 'answered-close' || block.answered ? 'closed-answered' : 'closed-unanswered'),
    }),
  });
}

/** The live sweep (fed snapshot saved run): every board's open blocks · answers via the one block view · resume rows and
 *  evidence lines through the checklist · mail through the msg store (idempotent by key). Fail-soft. */
export function liveSyncBlockClock(now: Date): BlockClockResult | null {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return null; // a test never writes the live ledgers
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { livePullPolicy, hasCoordinatorAuthority } = require('../kit/work-pull/index.js') as typeof import('../kit/work-pull/index.js');
  const clock = livePullPolicy().policy.blockClock;
  if (!clock) return null;
  const { elanousStateRoot } = require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js');
  const { effectiveInstanceRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const { cellBlocksPath, readCellBlockRows } = require('../steward/space/cell-block.js') as typeof import('../steward/space/cell-block.js');
  const { liveBlockView } = require('../kit/work-pull/block-view.js') as typeof import('../kit/work-pull/block-view.js');
  const { loadFederationLadder } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
  const { listChecklist, setItemIfSnapshot } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
  const { liveCellLanes } = require('../steward/space/sources.js') as typeof import('../steward/space/sources.js');
  const { MsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const root = effectiveInstanceRoot();
  const blocksFile = cellBlocksPath(root);
  const ladder = loadFederationLadder();
  const policy = livePullPolicy().policy;
  const open = openBlocksAllBoards(readCellBlockRows(blocksFile));
  const versions = [...new Set(open.map((b) => b.version))];
  const boards = new Map<string, ReturnType<typeof listChecklist>['items']>();
  const boardRead = new Map<string, boolean>();
  const items = (v: string) => { let i = boards.get(v); if (!i) { try { i = listChecklist(v).items; boardRead.set(v, i.length > 0); } catch { i = []; boardRead.set(v, false); } boards.set(v, i); } return i; };
  const inputs: OpenBlockIn[] = [];
  for (const v of versions) {
    const view = liveBlockView(v, { parentOf: (s) => ladder.parentOf(s) }, policy.blockResolve, root, clock);
    // Reuse the assignment door's merged-PR/receipt classification; never infer it from block prose.
    let judgeCells: Readonly<Record<string, string>> | null = null;
    if (open.some((b) => b.version === v && b.on.toUpperCase() === 'JUDGE-BUTLER')) {
      try { judgeCells = liveCellLanes(v, items(v)).cells; } catch { /* unknown: keep judge waits blocked until classification is readable */ }
    }
    for (const b of open.filter((x) => x.version === v)) {
      const board = items(v);
      const found = board.find((i) => i.id === b.cell);
      const cell = found ?? { id: b.cell };
      const answeredAtMs = view.answeredAt(cell);
      // a readable board without the cell, or a green/done cell = closed (an unreadable board = [] → never «gone»)
      const cellClosed = found ? found.status === 'green' || found.status === 'done' : boardRead.get(v) === true;
      inputs.push({ ...b, answered: answeredAtMs !== undefined, ...(answeredAtMs !== undefined ? { answeredAtMs } : {}), ...(cellClosed ? { cellClosed } : {}),
        ...(isAwaitingJudge(b, judgeCells) ? { awaitingJudge: true } : {}) });
    }
  }
  const store = new MsgStore();
  // BLOCK-AUTO-ANSWER ① — the clock's notices and climbs are folded at the source: ONE mail per recipient per
  // caseDigest.noticeBatchMinutes (src/kit/mail-route/steward-mail.yaml · 225 single notices in 2 h before this).
  const batch: BlockClockPost[] = [];
  const isCoordinator = (s: string) => { try { return hasCoordinatorAuthority(ladder.depthOf(s), policy); } catch { return false; } };
  const coordinatorOf = (s: string) => { try { return ladder.parentOf(s); } catch { return null; } };
  try {
    const out = syncBlockClock(inputs, {
      stateRoot: elanousStateRoot(), now, clock, isCoordinator, coordinatorOf,
      post: (key, to, body, meta) => { batch.push({ key, to: up(to), body, ...(meta ? { meta } : {}) }); return 0; },
      release: blockClockRelease(blocksFile, now, clock.sender),
      note: (b, line) => {
        const i = items(b.version).find((x) => x.id === b.cell);
        if (!i) return false;
        if ((i.evidence ?? '').split('\n').includes(line)) return true;
        try { setItemIfSnapshot(b.version, b.cell, { evidence: i.evidence ? `${i.evidence}\n${line}` : line }, clock.sender, { title: i.title, status: i.status, evidence: i.evidence ?? '' }); return true; } catch { return false; }
      },
    });
    let batchMs = 15 * 60_000;
    try { batchMs = (require('../kit/mail-route/steward-mail.js') as typeof import('../kit/mail-route/steward-mail.js')).readStewardMailPolicy().caseDigest.noticeBatchMs; } catch { /* the shipped 15 */ }
    // RECIPE-REACH — each block card carries the recipe for the live signals ⊕ its own text (or the find door).
    const withRecipe = (body: string): string => { try { return `${body}\n${(require('../kit/recipe-book/live.js') as typeof import('../kit/recipe-book/live.js')).liveRecipeReachLine({ text: body, door: true })}`; } catch { return body; } };
    for (const d of blockClockDigests(batch, inputs.filter((b) => !b.cellClosed), now, { clock, batchMs, owner: (on) => blockCaseOwner(on, { isCoordinator, coordinatorOf, clock }) })) {
      try { store.appendWithProvenance({ from: clock.sender, to: d.to, kind: 'notice', intent: 'info', body: withRecipe(d.body), refs: [`case:${BLOCK_CLOCK_CASE_DOMAIN}`] }, d.key); } catch { /* next batch */ }
    }
    // BLOCK-ANSWER-RUNNER-STATUS ③ — the climbs as ONE decision card per climb target (COS door tier ② · the card OP reads).
    for (const d of blockClimbCards(batch, now, { clock, batchMs })) {
      try { store.appendWithProvenance({ from: clock.sender, to: d.to, kind: 'decision', intent: 'decision', body: withRecipe(d.body), refs: [`case:${BLOCK_CLOCK_CASE_DOMAIN}`] }, d.key); } catch { /* next batch */ }
    }
    // 관측: one row per sweep (`eln logs --category block-clock`) — 20:2x the releases lived only in cell-blocks.jsonl.
    debug.log('block-clock', 'sweep', { open: inputs.length, unanswered: inputs.filter((b) => !b.answered && !b.cellClosed).length,
      released: out.released.length, closed: out.closed.length, opened: out.opened.length, escalated: out.escalated.length, resolved: out.resolved.length, digests: batch.length });
    return out;
  } finally { store.close(); }
}

/** A climb's structured facts (BLOCK-ANSWER-RUNNER-STATUS ③ — the decision card groups by owner from these, never the body). */
export interface ClimbMeta { readonly owner: string; readonly cell: string; readonly version: string; readonly by: string; readonly on: string; readonly ageMin: number }

/** One clock post the sweep wanted to send (notice or climb) — folded into the recipient's batch. */
export interface BlockClockPost { readonly key: string; readonly to: string; readonly body: string; readonly meta?: ClimbMeta }

/**
 * BLOCK-ANSWER-RUNNER-STATUS ③ — this sweep's climbs (posts carrying {@link ClimbMeta}) as ONE decision card per climb target per
 * batch window (idempotent key `…:climb:<to>:<window>`): «주인 TC 가 65분+ 무응답 블록 3건(최고 82분) · …» ⊕ the oldest cells ⊕
 * the answer door. Pure.
 */
export function blockClimbCards(posts: readonly BlockClockPost[], now: Date, o: { clock: BlockClock; batchMs: number }): Array<{ key: string; to: string; body: string }> {
  const window = Math.floor(now.getTime() / Math.max(60_000, o.batchMs));
  const climbs = posts.filter((p): p is BlockClockPost & { meta: ClimbMeta } => p.meta !== undefined && p.key.endsWith(':escalated'));
  const out: Array<{ key: string; to: string; body: string }> = [];
  for (const to of [...new Set(climbs.map((p) => p.to))].sort()) {
    const mine = climbs.filter((p) => p.to === to);
    const owners = [...new Set(mine.map((p) => p.meta.owner))].sort((a, b) => mine.filter((p) => p.meta.owner === b).length - mine.filter((p) => p.meta.owner === a).length || a.localeCompare(b));
    const lines = owners.map((owner) => {
      const of = mine.filter((p) => p.meta.owner === owner).sort((a, b) => b.meta.ageMin - a.meta.ageMin);
      const cells = of.slice(0, 5).map((p) => `${p.meta.cell}(${p.meta.by}→${p.meta.on} · ${p.meta.ageMin}m)`).join(' · ');
      return `주인 ${owner} 가 ${o.clock.escalateMin}분+ 무응답 블록 ${of.length}건(최고 ${of[0]!.meta.ageMin}분) — ${cells}`;
    });
    out.push({ key: `${BLOCK_CLOCK_CASE_DOMAIN}:climb:${to}:${window}`, to, body:
      `[block 무응답 상향 · ${o.clock.escalateMin}분] ${lines.join(' / ')} — 답: eln work answer <칸> --seat <주인> --text "<답>" · 수행선·판 질문이면 손이 --about runner|board 로 다시 막으면 즉시 자동 답 · ${o.clock.releaseMin}분이면 block 은 풀리고 칸은 풀로 간다` });
  }
  return out;
}

/**
 * BLOCK-AUTO-ANSWER ① — one digest mail per recipient per batch window (idempotent key `…:digest:<to>:<window>`): the open
 * unanswered blocks that recipient owns («열린 block N · 45분+ M») ⊕ this sweep's new notices / climbs ⊕ the top kinds and
 * waiting hands. Pure.
 */
export function blockClockDigests(posts: readonly BlockClockPost[], blocks: readonly (OpenBlockIn & { kind?: string })[], now: Date,
  o: { clock: BlockClock; batchMs: number; owner: (on: string) => string }): Array<{ key: string; to: string; body: string }> {
  const window = Math.floor(now.getTime() / Math.max(60_000, o.batchMs));
  const mins = Math.round(o.batchMs / 60_000);
  const out: Array<{ key: string; to: string; body: string }> = [];
  for (const to of [...new Set(posts.map((p) => p.to))].sort()) {
    const mine = posts.filter((p) => p.to === to);
    const climbs = mine.filter((p) => p.key.endsWith(':escalated')).length;
    const owned = blocks.filter((b) => !b.answered && up(o.owner(b.on)) === to);
    const old = owned.filter((b) => blockClockStage(b.at, now.getTime(), false, o.clock) !== 'fresh');
    const top = (f: (b: OpenBlockIn & { kind?: string }) => string): string => {
      const n = new Map<string, number>();
      for (const b of old) n.set(f(b), (n.get(f(b)) ?? 0) + 1);
      return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(' · ');
    };
    const cells = old.slice().sort((a, b) => a.at.localeCompare(b.at)).slice(0, 5).map((b) => `${b.cell}(${up(b.by)} · ${ageMin(b, now)}m)`).join(' · ');
    out.push({ key: `${BLOCK_CLOCK_CASE_DOMAIN}:digest:${to}:${window}`, to, body:
      `[block 묶음 · ${mins}분] ${to} 앞 열린 block ${owned.length} · ${o.clock.answerMin}분+ ${old.length} · 새 알림 ${mine.length - climbs} · 상향 ${climbs}`
      + `${old.length ? ` · 꼴: ${top((b) => b.kind ?? 'question')} · 기다리는 손: ${top((b) => up(b.by))} · 오래된 칸: ${cells}` : ''}`
      + ` — 정해진 꼴(A~D)은 우편 집사가 답한다 · 남은 결정 = eln work answer --to-me (${o.clock.releaseMin}분이면 풀로 간다)` });
  }
  return out;
}
