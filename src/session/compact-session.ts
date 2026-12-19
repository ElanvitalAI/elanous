// ── Auto-compaction for persisted sessions (Loop engineering §5-⑤) ──
//
// Bridges the session JSONL layer to the existing compact pipeline so a
// long-running autonomous continuation loop can compress its grown
// transcript in place instead of reloading an ever-growing history each
// turn (codex `run_auto_compact` pattern — token-threshold trigger,
// replace history with [summary, …tail], then continue).
//
// This module is deliberately isolated from the shared hot-path
// `runTurn`: it operates on a session id, loads → decides → compacts →
// rewrites, and touches no interactive caller. The continuation loop
// (Phase B) calls it pre-turn.
//
// codex #1 (compact.rs:284 `remove_first_item`) is ported here as a
// drop-oldest retry loop: when the summarizer itself overflows on a
// huge transcript, elanous's provider returns null and the pipeline
// no-ops. Rather than give up (fatal for an unattended run), we shed
// the oldest non-preserved assistant/tool-carrier row and retry so the
// summarizer input shrinks until it fits. ★ COMPACT P0(OP #123867) —
// 사람 user 행은 결코 흘리지 않는다(원문 보존 계약이 우선).

import type { ContentBlock, LLMMessage } from '../llm.js';
import { estimateTokens } from '../tokens.js';
import { debug } from '../debug/log.js';
import { shouldAutoCompact } from '../compact/auto.js';
import { runCompactPipeline, isHumanUserMessage } from '../compact/pipeline.js';
import { queueNoticeHead } from '../chat/interjection.js';
import { getDefaultCompactProvider, type CompactProvider } from '../compact/provider.js';
import type { ChatAutoCompactConfig } from '../user-config/chat.js';
import {
  loadSession,
  rewriteSessionMessages,
  sessionRoot,
  withSessionLock,
  SessionLockTimeoutError,
  type SerializedMessage,
  type SessionLockOpts,
} from './index.js';

export interface CompactSessionOpts {
  /** Active model id — drives context-window inference + summarizer
   *  routing. */
  modelId?: string;
  config: ChatAutoCompactConfig;
  /** Override the compact provider (test injection). Defaults to the
   *  shipped `getDefaultCompactProvider()`. */
  provider?: CompactProvider;
  /** codex #1 — max drop-oldest retries when the summarizer overflows /
   *  returns nothing. Default 3. */
  maxOverflowRetries?: number;
  root?: string;
  /** Force compaction unconditionally — bypass the shouldAutoCompact token-
   *  ratio gate. For the external `elanous session compact --force` trigger:
   *  run the full pipeline (incl. Layer 3 summarize) regardless of how full
   *  the context is. Below-threshold histories may still no-op if there is
   *  nothing to summarize. */
  force?: boolean;
  /** Cooldown-gated watchdog repair. Retry smaller prefixes without dropping rows. */
  stallRepair?: boolean;
  /** CONTEXT-BUDGET-ROTATION — 요약 모델 명시 오버라이드(«명시 > 셀프»).
   *  RunCompactOpts.summarizerModel 로 통과한다. */
  summarizerModel?: string;
  /** Prepare the rewritten session without persisting it until accepted. */
  prepareOnly?: boolean;
  /** Internal — this call is the one retry after the store's prefix changed under a summary. */
  storeChangedRetry?: boolean;
  /** Optional bounded per-session lock timings for the commit critical section. */
  lockOpts?: SessionLockOpts;
}

export interface CompactSessionResult {
  fired: boolean;
  reason: string;
  /** Message count before / after the rewrite. Equal when not fired. */
  before: number;
  after: number;
  usedTokens: number;
  ratio: number;
  /** Whether Layer 3 (LLM summarize) produced the compaction (vs a
   *  Layer 5 truncate fallback). */
  layer3Applied: boolean;
  /** How many drop-oldest retries the overflow guard consumed. */
  overflowRetries: number;
  preparedMessages?: SerializedMessage[];
  commit?: () => void;
}

/** OP-LONG-SESSION-COMPACT — audit-only rows (tool telemetry · goal-loop interim replies). chat.ts
 *  toLLM never replays them. The compactor leaves them out of the summarizer input and keeps the
 *  ORIGINAL stored rows (role `tool`, ts, from, turn_id) byte-for-byte — never converted to `user`,
 *  which would replay audit content as if the person had said it. */
function isAuditRow(m: SerializedMessage): boolean {
  return m.role === 'tool' || m.goalInterim === true || m.compactedReply === true;
}

/** TUI-ANSWER-VANISH-ON-TOOLCALL — an answer the person already saw (a final or failure reply). Summarizing it
 *  away used to delete the row from the store, so the next transcript reload (the Next TUI reloads on the first
 *  tool event of the following turn) wiped the answer from the screen. It is summarized once, then kept as a
 *  display-only row (`compactedReply`): never replayed (chat.ts toLLM), never summarized again. */
function isShownReplyRow(m: SerializedMessage): boolean {
  return m.role === 'assistant' && m.goalInterim !== true
    && (m.compactedReply === true || m.replyFinal === true || m.replyFailure === true);
}

/** ★ ELN-COMPACT-REAL(OP #135458 §4-4②) — agent/system 전송원(`from`)을 가진 user 행(자리
 *  우편 알림·시스템 통지)은 원문 보존 대상이 아니다: `[seat-mail <msgId> from <seat>] <첫 줄>`
 *  한 줄 스텁으로 응축된다. 사람(human/`from` 부재)만 원문 보존 계약(COMPACT P0 OP #123867)의
 *  대상이다. 행 정체성(role·ts·from·turn_id)은 그대로 두고 content/tokenEstimate만 바꾼다. */
function stubMailRow(m: SerializedMessage): SerializedMessage {
  if (m.role !== 'user') return m;
  const from = m.from;
  if (from?.kind === 'human') return m;
  // A queue notice row saved without `from` (the TUI notice door) is machine mail too.
  const noticeHead = !from ? queueNoticeHead(m.content) : null;
  if (!from && !noticeHead) return m;
  // ④ The stub keeps the mail's own body, not the boilerplate lead note / frame line.
  const body = mailStubBody(m.content);
  const sender = from ? (from.seat ?? from.kind) : (noticeHead?.senders?.join(',') || noticeHead?.source || 'notice');
  const stub = `[seat-mail ${from?.msgId ?? noticeHead?.msgIds?.join(',') ?? '(unnumbered)'} from ${sender}] ${body}`;
  return { ...m, content: stub, tokenEstimate: estimateTokens(stub) };
}

/** Max body characters a compacted mail stub keeps (TRAIN-0626-FOLLOWUP #40206: 400 → 2000 — a stub that only kept
 *  400 chars cut the mail's actionable details mid-sentence; 2000 keeps a workable body at ~500 tokens a stub). */
export const MAIL_STUB_BODY_CHARS = 2000;

/** The mail's own words in a stored notice row: our harness lines (lead notes · frame/digest tags · headers · unread
 *  counts) are dropped, `msg:<id> · ` / digest-entry heads are cut, the rest is folded to one line. 순수. */
export function mailStubBody(content: string, max = MAIL_STUB_BODY_CHARS): string {
  const { recallKeyText } = require('./human-envelope.js') as typeof import('./human-envelope.js');
  const flat = recallKeyText(content, undefined).replace(/\s+/gu, ' ').trim();
  const text = flat || (content.split('\n', 1)[0] ?? '');
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

/** SerializedMessage → LLM wire role, for conversation rows only (audit rows never get here). */
function toLLMMessage(m: SerializedMessage): LLMMessage {
  const role: LLMMessage['role'] =
    m.role === 'user' ? 'user'
    : m.role === 'assistant' ? 'assistant'
    : m.role === 'system' ? 'system'
    : 'user';
  // ④ human = from.kind === 'human'; a notice row saved without `from` is machine mail; a legacy row without `from`
  // that is not a notice stays human (old sessions recorded no source).
  const speaker: LLMMessage['speaker'] = role !== 'user' ? undefined
    : m.from ? m.from.kind
    : queueNoticeHead(m.content) || m.content.startsWith('[seat-mail ') ? 'system' : undefined;
  return speaker ? { role, content: m.content, speaker } : { role, content: m.content };
}

/** Collapse an LLM message back to a stored string. Continuation
 *  history is already string-only; ContentBlock[] (interactive image
 *  turns) is flattened to its text blocks defensively. */
function collapseContent(content: LLMMessage['content']): string {
  if (typeof content === 'string') return content;
  return (content as ContentBlock[])
    .filter(b => (b as ContentBlock).type === 'text')
    .map(b => (b as { text: string }).text)
    .join('\n');
}

function toSerialized(m: LLMMessage, ts: string): SerializedMessage {
  const content = collapseContent(m.content);
  const role: SerializedMessage['role'] =
    m.role === 'assistant' ? 'assistant'
    : m.role === 'system' ? 'system'
    : 'user';
  return { role, content, ts, tokenEstimate: estimateTokens(content) };
}

/** Index of the oldest droppable message outside the preserve window, or -1 when nothing is
 * droppable so the retry loop terminates. ★ COMPACT P0(OP #123867 · JUD-B #124147 · OP
 * #124161) — 사람 user 행은 원문 보존 계약 때문에 drop 후보에서 제외된다: overflow
 * 재시도는 assistant·tool_result 캐리어 행만 줄인다. 후보가 사람 user 뿐이면 -1 로
 * 즉시 종결한다(보존이 압축 성공보다 우선). */
function dropOldestIndex(messages: LLMMessage[], preserveLastN: number): number {
  const preserveFrom = Math.max(0, messages.length - preserveLastN);
  for (let i = 0; i < preserveFrom; i++) {
    const m = messages[i]!;
    if (m.role === 'system') continue;
    if (isHumanUserMessage(m)) continue;
    return i;
  }
  return -1;
}

const ZERO = (before: number, reason: string, usedTokens = 0, ratio = 0): CompactSessionResult => ({
  fired: false,
  reason,
  before,
  after: before,
  usedTokens,
  ratio,
  layer3Applied: false,
  overflowRetries: 0,
});

/** Compact a persisted session in place when its history exceeds the
 *  configured token ratio. No-op (fired:false) below threshold, when
 *  disabled, or when the pipeline produces no reduction. Never throws
 *  on LLM failure — the overflow guard + pipeline fallbacks fail open,
 *  leaving the original history untouched. */
/** OP-LONG-SESSION-COMPACT-LOCK — the write after an async summary never overwrites rows that
 *  arrived in the meantime, even across processes. The re-read, prefix check, and atomic rewrite
 *  all run inside the cross-process per-session lock (no unlocked fallback on timeout):
 *  - unchanged, or only grown by appends (the snapshot is still its prefix): write the compacted
 *    history followed by every appended row, in order;
 *  - prefix changed (a row edited or the store rewritten): write nothing and report it;
 *  - lock timeout: fail closed — write nothing and report `lock-timeout`. */
type StoreWrite = 'written' | 'prefix-changed' | 'missing' | 'lock-timeout';

function writeKeepingAppends(
  sessionId: string,
  snapshot: readonly SerializedMessage[],
  rewritten: readonly SerializedMessage[],
  root: string | undefined,
  lockOpts?: SessionLockOpts,
): { outcome: StoreWrite; written: SerializedMessage[] } {
  const effectiveRoot = root ?? sessionRoot();
  try {
    return withSessionLock(sessionId, effectiveRoot, () => {
      const current = loadSession(sessionId, effectiveRoot)?.messages;
      if (!current) return { outcome: 'missing' as const, written: [] };
      const prefixIntact = current.length >= snapshot.length
        && snapshot.every((row, i) => JSON.stringify(row) === JSON.stringify(current[i]));
      if (!prefixIntact) return { outcome: 'prefix-changed' as const, written: [] };
      const written = [...rewritten, ...current.slice(snapshot.length)];
      rewriteSessionMessages(sessionId, written, effectiveRoot, 'compaction');
      return { outcome: 'written' as const, written };
    }, lockOpts);
  } catch (err) {
    if (err instanceof SessionLockTimeoutError) {
      return { outcome: 'lock-timeout', written: [] };
    }
    throw err;
  }
}

/** Flush buffered debug/log-diet handles after one-shot CLI compaction so no handle lingers before exit. */
export function releaseCompactSessionHandles(): void {
  try {
    debug.drainLogDietPending();
  } catch {
    /* exit cleanup must never fail the command */
  }
}

export async function compactSessionHistory(
  sessionId: string,
  opts: CompactSessionOpts,
): Promise<CompactSessionResult> {
  const loaded = loadSession(sessionId, opts.root);
  if (!loaded) return ZERO(0, 'session-not-found');
  const before = loaded.messages.length;

  const rows = loaded.messages;
  // §4-4② — machine-mail rows enter BOTH the summarizer input and the rewritten store as
  // one-line stubs (agent/system `from` rows are not preserved verbatim; only human rows are).
  const stubbed = rows.map(stubMailRow);
  // Conversation rows only; `workingRows[k]` is the stored index of `working[k]`.
  const convoIdx: number[] = [];
  for (let i = 0; i < rows.length; i++) if (!isAuditRow(rows[i]!)) convoIdx.push(i);
  const llm = convoIdx.map(i => toLLMMessage(stubbed[i]!));
  const decision = shouldAutoCompact(llm, opts.modelId, opts.config);
  // Force bypasses the token-ratio gate (external `elanous session compact
  // --force`); otherwise the auto path no-ops below threshold.
  if (!decision.fire && !opts.force) {
    return ZERO(before, decision.reason, decision.usedTokens, decision.ratio);
  }
  debug.log('compact.session', opts.force && !decision.fire ? 'force' : 'auto', {
    sessionId, before, ratio: Number(decision.ratio.toFixed(2)),
    usedTokens: decision.usedTokens, forced: opts.force === true,
  });

  const provider = opts.provider ?? getDefaultCompactProvider();
  const maxRetries = opts.maxOverflowRetries ?? 3;
  const policy = { preserveLastN: opts.config.preserveLastN };

  // codex #1 remove_first_item — run the pipeline; if it produced no
  // reduction (summarizer overflow / null + no fallback target), shed
  // the oldest non-preserved assistant/tool-carrier row and retry so the
  // summarizer input shrinks until it fits. 사람 user 행은 drop 후보에서
  // 제외된다(COMPACT P0 OP #123867 · OP #124161) — 후보가 없으면 no-op 로 끝난다.
  let working = llm;
  let workingRows = convoIdx;
  const run = () => runCompactPipeline(working, {
    sessionId,
    provider,
    policy,
    stallRepair: opts.stallRepair,
    ...(opts.modelId ? { activeModelId: opts.modelId } : {}),
    ...(opts.summarizerModel ? { summarizerModel: opts.summarizerModel } : {}),
  });
  let result = await run();
  let overflowRetries = 0;
  const applied = (r: typeof result): boolean =>
    r.diagnostics.layer3SummaryApplied === 1 || r.diagnostics.layer5FallbackTruncated === 1;

  while (!applied(result) && overflowRetries < maxRetries) {
    if (opts.stallRepair) {
      // Persisted strings have no tool_result fallback. Bisect the summary
      // range, keeping the untouched suffix in the pipeline's verbatim tail.
      // An already-open breaker gets just one probe per watchdog cooldown.
      if (result.diagnostics.breakerTripped || result.diagnostics.layer4VerifyVerdict === 'rejected') break;
      const end = Math.max(0, working.length - policy.preserveLastN) >>> 1;
      if (end <= 1 || dropOldestIndex(working, working.length - end) < 0) break;
      policy.preserveLastN = working.length - end;
      debug.log('compact.session', 'stall-retry', { sessionId, summaryRows: end });
    } else {
      const drop = dropOldestIndex(working, opts.config.preserveLastN);
      if (drop < 0) break;
      working = [...working.slice(0, drop), ...working.slice(drop + 1)];
      workingRows = [...workingRows.slice(0, drop), ...workingRows.slice(drop + 1)];
    }
    overflowRetries++;
    result = await run();
  }

  if (!applied(result)) {
    return {
      ...ZERO(before, 'no-op', decision.usedTokens, decision.ratio),
      overflowRetries,
    };
  }

  const ts = new Date().toISOString();
  const rewritten = rewriteKeepingAuditRows(stubbed, workingRows, result, ts);
  // Deferred commit (codex request-size guard): the same append-keeping write; a changed prefix
  // or lock timeout skips the commit and leaves the store as it is.
  const commit = () => {
    const { outcome } = writeKeepingAppends(sessionId, rows, rewritten, opts.root, opts.lockOpts);
    if (outcome !== 'written') debug.log('session.compact', 'skipped', { sessionId, reason: `commit-${outcome}` }, { level: 'warn' });
  };
  if (!opts.prepareOnly) {
    const { outcome, written } = writeKeepingAppends(sessionId, rows, rewritten, opts.root, opts.lockOpts);
    if (outcome === 'prefix-changed' && !opts.storeChangedRetry) {
      // One retry from a fresh snapshot.
      debug.log('session.compact', 'retry', { sessionId, reason: 'store-prefix-changed' }, { level: 'warn' });
      return compactSessionHistory(sessionId, { ...opts, storeChangedRetry: true });
    }
    if (outcome !== 'written') {
      const skipReason = outcome === 'prefix-changed'
        ? 'store-changed'
        : outcome === 'lock-timeout'
          ? 'lock-timeout'
          : 'store-missing';
      debug.log('session.compact', 'skipped', { sessionId, reason: skipReason }, { level: 'warn' });
      return { ...ZERO(before, skipReason, decision.usedTokens, decision.ratio), overflowRetries };
    }
    return {
      fired: true,
      reason: decision.reason,
      before,
      after: written.length,
      usedTokens: decision.usedTokens,
      ratio: decision.ratio,
      layer3Applied: result.diagnostics.layer3SummaryApplied === 1,
      overflowRetries,
    };
  }
  return {
    fired: true,
    reason: decision.reason,
    before,
    after: rewritten.length,
    usedTokens: decision.usedTokens,
    ratio: decision.ratio,
    layer3Applied: result.diagnostics.layer3SummaryApplied === 1,
    overflowRetries,
    ...(opts.prepareOnly ? { preparedMessages: rewritten, commit } : {}),
  };
}

/** Map the pipeline output back onto the stored rows without converting any role.
 *  - Layer 3 (LLM summary, written first since no anchors are pinned here): the audit rows before the
 *    kept tail stay in their original order, then the summary (+ structurally preserved user
 *    messages · COMPACT P0 OP #123867), then the stored tail rows as they are — audit rows inside
 *    the tail keep their position.
 *  - Otherwise (Layer 5 truncation, one message per working row): each kept conversation row keeps its
 *    stored identity with only its content updated; audit rows stay where they are. */
function rewriteKeepingAuditRows(
  rows: readonly SerializedMessage[],
  workingRows: readonly number[],
  result: Awaited<ReturnType<typeof runCompactPipeline>>,
  ts: string,
): SerializedMessage[] {
  const messages = result.messages;
  const summaryAt = messages.findIndex(m => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('<context_summary>'));
  if (result.diagnostics.layer3SummaryApplied === 1 && summaryAt >= 0) {
    // ★ COMPACT P0 (OP #123867) — user 메시지는 원문 보존으로 summary 뒤에 살아
    //   있다(Wave 7 replay 폐지). summary 이후 블록 = 보존 user P개 + tail T개 →
    //   tail 은 마지막 T개 working rows 에 1:1, 보존 user 는 원본 행 그대로.
    const preserved = result.preservedUserIndices ?? [];
    const tailLen = messages.length - summaryAt - 1 - preserved.length;
    const tailStart = tailLen > 0 ? workingRows[workingRows.length - tailLen]! : rows.length;
    const anchors = workingRows.slice(0, summaryAt);
    const preservedAt = new Set(preserved
      .map(pos => workingRows[pos])
      .filter((row): row is number => row !== undefined));
    // Keep display and audit rows together in their original relative order after the summary.
    // Separating tool rows from user/reply rows reorders mid-turn interjections on reload.
    const keptHead: SerializedMessage[] = [];
    const afterSummary: SerializedMessage[] = [];
    rows.slice(0, tailStart).forEach((row, i) => {
      if (anchors.includes(i)) keptHead.push(row);
      else if (isShownReplyRow(row)) afterSummary.push(row.compactedReply === true ? row : { ...row, compactedReply: true });
      else if (preservedAt.has(i)) afterSummary.push(row);
      else if (isAuditRow(row)) afterSummary.push(row);
    });
    const keptReplies = afterSummary.filter(row => row.role === 'assistant').length;
    if (keptReplies > 0) debug.log('compact.session', 'replies-kept', { keptReplies });
    return [
      ...keptHead,
      toSerialized(messages[summaryAt]!, ts),
      ...afterSummary,
      ...rows.slice(tailStart),
    ];
  }
  // An output that does not line up 1:1 with the working rows cannot be mapped safely — keep the store.
  if (messages.length !== workingRows.length) return [...rows];
  const kept = new Map<number, LLMMessage>();
  workingRows.forEach((rowIndex, k) => kept.set(rowIndex, messages[k]!));
  return rows.flatMap((row, i) => {
    if (isAuditRow(row)) return [row];
    const message = kept.get(i);
    if (!message) return [];
    const content = collapseContent(message.content);
    return [content === row.content ? row : { ...row, content, tokenEstimate: estimateTokens(content) }];
  });
}
