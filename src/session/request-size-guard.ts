import { doneSoFar, holdsDoneList } from '../compact/done-so-far.js';
import { recoverToolOutputChunk } from '../compact/archive.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
// TUI-TOKEN-GUARD-WIRE — shared request-size guard (#32254 cap).
//
// The 400k-char cap used to be built only inside `session/chat.ts runTurn`.
// The production TUI does not run that function: it goes
// DashboardSession → bridgeCoreTurnToAcp → runCoreTurn/runGoalLoop, so the
// guard never reached `llm.ts` and no `request-size-compact` event fired
// (root cause: seat-state/OP/tmp/TUI-TOKEN-BURN-ROOT-CAUSE-1028.md).
//
// This module owns the guard construction so both paths share one policy:
//   - `createRequestSizeGuard` — the `LLMOpts.requestSizeGuard` object.
//     The first measured request may use a caller hook (`compactFirstRequest`)
//     that compacts the caller's *persisted* history; every other request
//     (and a first request whose hook declines) compacts the live message list.
//   - `compactLiveMessages` — the live compaction (Layer 1/2 + optional
//     Layer 3 summarize) shared by the guard and by hosts that compact their
//     own history store.
//   - `estimateRequestChars` — cheap pre-send estimate (JSON chars of the
//     messages plus tool specs) used by the ACP bridge preflight.
//
// `llm.ts` applies the compacted list to its provider copy, then invokes the
// optional `onCompacted` callback to replace `streamLLMWithTools`'s canonical
// history before the next tool round. A host writer may additionally persist
// the session-facing transcript across turns.

import { createHash } from 'node:crypto';
import type { LLMMessage, LLMOpts } from '../llm/types.js';
import type { CompactProvider } from '../compact/provider.js';
import { truncateProportional } from '../compact/truncate-proportional.js';
import { appendArchiveEntry, archiveReferencePath, getDefaultArchiveDir, inspectArchive } from '../compact/archive.js';
import { CHAT_DEFAULTS, type ChatRequestSizeConfig } from '../user-config/chat.js';
import { getUserConfig } from '../user-config/reader.js';

/** #32254 — the wire cap for Codex TUI requests (serialized body chars). The live value is
 *  `chat.requestSize.maxChars` (config); this is its default. */
export const REQUEST_SIZE_MAX_CHARS = CHAT_DEFAULTS.requestSize.maxChars;

/** TURN-REQUEST-SIZE-LOSS — the request-size thresholds from `chat.requestSize` (defaults in code, a user may set them
 *  in the config file). Read at call time; an unreadable config falls back to the defaults. */
export function requestSizePolicy(): ChatRequestSizeConfig {
  try {
    return getUserConfig().chat?.requestSize ?? CHAT_DEFAULTS.requestSize;
  } catch {
    return CHAT_DEFAULTS.requestSize;
  }
}

export type RequestSizeGuard = NonNullable<LLMOpts['requestSizeGuard']>;
export type RequestSizeMeasurement = Parameters<NonNullable<RequestSizeGuard['onMeasured']>>[0];
export type RequestSizeCompactInfo = Parameters<RequestSizeGuard['compactMessages']>[1];
export type RequestSizeCompactResult = Awaited<ReturnType<RequestSizeGuard['compactMessages']>>;

export type RunCompactPipeline = typeof import('../compact/pipeline.js').runCompactPipeline;

export interface CompactLiveMessagesOptions {
  sessionId?: string;
  activeModelId?: string;
  preserveLastN?: number;
  archiveEnabled?: boolean;
  archiveDir?: string;
  /** Test seam — defaults to the real `runCompactPipeline` with the default compact provider. */
  runCompactPipeline?: RunCompactPipeline;
}

function currentUserTextIndex(messages: LLMMessage[]): number {
  // Dashboard ACP marks the just-entered turn explicitly. That provenance
  // wins over transcript-shaped user/tool-result messages in the same wire.
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]! as LLMMessage & { transientTurnUser?: boolean };
    if (message.role !== 'user' || message.transientTurnUser !== true) continue;
    const hasText = typeof message.content === 'string' ? message.content.length > 0
      : message.content.some(block => block.type === 'text' && block.text.length > 0);
    if (hasText) return i;
  }
  let turnStart = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== 'assistant') continue;
    if (typeof message.content === 'string') {
      if (message.content.length > 0) {
        turnStart = i + 1;
        break;
      }
      continue;
    }
    const hasToolUse = message.content.some(block => block.type === 'tool_use');
    const hasText = message.content.some(block => block.type === 'text' && block.text.length > 0);
    if (!hasToolUse && hasText) {
      turnStart = i + 1;
      break;
    }
  }
  const turnToolUseIds = new Set<string>();
  for (let i = turnStart; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role !== 'assistant' || typeof message.content === 'string') continue;
    for (const block of message.content) if (block.type === 'tool_use') turnToolUseIds.add(block.id);
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (i < turnStart) break;
    if (message.role !== 'user') continue;
    const hasText = typeof message.content === 'string' ? message.content.length > 0
      : message.content.some(block => block.type === 'text' && block.text.length > 0);
    if (!hasText) continue;
    const isToolResultForThisTurn = typeof message.content !== 'string'
      && message.content.some(block => block.type === 'tool_result' && turnToolUseIds.has(block.tool_use_id));
    if (!isToolResultForThisTurn) return i;
  }
  return -1;
}

function compactMixedMessageText(messages: LLMMessage[], opts: CompactLiveMessagesOptions, includeSeparate = false): { messages: LLMMessage[]; reason: string } | null {
  if (opts.archiveEnabled === false) return null;
  const sessionId = opts.sessionId ?? 'default';
  const dir = opts.archiveDir ?? getDefaultArchiveDir();
  let changed = false;
  const currentUserIndex = currentUserTextIndex(messages);
  const compactText = (text: string, messageIndex: number, blockIndex?: number): string => {
    if (text.length <= 8_000) return text;
    const hash = createHash('sha256').update(text, 'utf16le').digest('hex');
    const pointer = `[Full text (${text.length} chars) saved to: ${archiveReferencePath(sessionId, dir)}] [message index: ${messageIndex}${blockIndex === undefined ? '' : `, block index: ${blockIndex}`}] [sha256-utf16le: ${hash}]\n`;
    const replacement = pointer + truncateProportional({ text, maxChars: Math.max(0, 8_000 - pointer.length) });
    if (replacement.length >= text.length || !appendArchiveEntry({
      ts: Date.now(), layer: 'truncate-proportional', sessionId,
      origin: { kind: 'truncated_tail', messageIndex }, content: text, replacement,
    }, dir)) return text;
    changed = true;
    return replacement;
  };
  const result = messages.map((message, index) => {
    if (message.role === 'system' || index === currentUserIndex) return message;
    if (typeof message.content === 'string') {
      return includeSeparate ? { ...message, content: compactText(message.content, index) } : message;
    }
    if (!includeSeparate && !message.content.some(block => block.type === 'tool_result')) return message;
    return { ...message, content: message.content.map((block, blockIndex) => block.type === 'text'
      ? { ...block, text: compactText(block.text, index, blockIndex) } : block) };
  });
  return changed ? { messages: result, reason: 'mixed-message-text-compact' } : null;
}

/** Compact a live message list. Returns `null` when no layer changed anything. */
export async function compactLiveMessages(
  messages: LLMMessage[],
  opts: CompactLiveMessagesOptions,
): Promise<{ messages: LLMMessage[]; reason: string } | null> {
  const mixed = compactMixedMessageText(messages, opts);
  if (mixed) return mixed;
  let run = opts.runCompactPipeline;
  let provider: CompactProvider | undefined;
  if (!run) {
    run = (await import('../compact/pipeline.js')).runCompactPipeline;
    provider = (await import('../compact/provider.js')).getDefaultCompactProvider();
  }
  const compacted = await run(messages, {
    ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(opts.activeModelId !== undefined ? { activeModelId: opts.activeModelId } : {}),
    policy: {
      ...(opts.preserveLastN !== undefined ? { preserveLastN: opts.preserveLastN } : {}),
      ...(opts.archiveEnabled !== undefined ? { archiveEnabled: opts.archiveEnabled } : {}),
      ...(opts.archiveDir !== undefined ? { archiveDir: opts.archiveDir } : {}),
    },
  });
  const diagnostics = compacted.diagnostics;
  const changed = diagnostics.layer1ResponsesTrimmed > 0
    || diagnostics.layer2MicrocompactCleared > 0
    || diagnostics.layer3SummaryApplied === 1
    || diagnostics.layer5FallbackTruncated === 1;
  return changed ? { messages: compacted.messages, reason: 'live-request-compact' } : null;
}

export interface CreateRequestSizeGuardOptions {
  maxChars?: number;
  /** Live-compaction options, resolved lazily at compaction time (config is
   *  read only when a request is actually over the cap). */
  compactOptions: () => CompactLiveMessagesOptions;
  /** First measured request only: compact the caller's persisted history and
   *  return the rebuilt request. `null` falls through to live compaction. */
  compactFirstRequest?: (
    currentMessages: LLMMessage[],
    info: RequestSizeCompactInfo,
  ) => Promise<RequestSizeCompactResult>;
  onCompacted?: RequestSizeGuard['onCompacted'];
  onMeasured?: (measurement: RequestSizeMeasurement) => void;
}

function preservesActiveInstructions(before: LLMMessage[], after: LLMMessage[]): boolean {
  const currentUser = before[currentUserTextIndex(before)];
  const candidates = before.filter(message => (message.role === 'system'
    && (message as LLMMessage & { transientPreamble?: boolean }).transientPreamble !== true)
    || message === currentUser);
  const sameProtectedContent = (left: LLMMessage, right: LLMMessage) =>
    left.role === right.role && JSON.stringify(left.content) === JSON.stringify(right.content);
  // A transient preamble and historical system message may intentionally
  // have identical content. If provenance was stripped by a caller, one
  // surviving copy still preserves that instruction; don't require twins.
  const protectedMessages = candidates.filter((message, index) =>
    candidates.findIndex(candidate => sameProtectedContent(candidate, message)) === index);
  let cursor = 0;
  for (const message of after) {
    if (cursor < protectedMessages.length && sameProtectedContent(message, protectedMessages[cursor]!)) cursor++;
  }
  return cursor === protectedMessages.length;
}

export function createRequestSizeGuard(opts: CreateRequestSizeGuardOptions): RequestSizeGuard {
  let measuredProviderRequests = 0;
  const policy = requestSizePolicy();
  const maxChars = opts.maxChars ?? policy.maxChars;
  return {
    maxChars,
    recoverToolOutput: (args) => {
      const options = opts.compactOptions();
      if (!options.sessionId || options.archiveEnabled === false) return { ok: false, error: 'archive_disabled' };
      if (typeof args.tool_use_id !== 'string' || typeof args.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(args.sha256)) return { ok: false, error: 'invalid_selector' };
      return recoverToolOutputChunk(options.sessionId, args.tool_use_id, args.offset as number, args.limit as number, options.archiveDir, args.sha256);
    },
    compactAtChars: Math.floor(maxChars * policy.compactRatio),
    trimTargetRatio: policy.trimTargetRatio,
    trimOldest: async (messages, measure, targetChars) => {
      const options = opts.compactOptions();
      return trimOldestMessages(messages, measure, targetChars, {
        ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
        ...(options.archiveEnabled !== undefined ? { archiveEnabled: options.archiveEnabled } : {}),
        ...(options.archiveDir !== undefined ? { archiveDir: options.archiveDir } : {}),
      });
    },
    shrinkOverCap: async (messages, measure, maxChars) => {
      const options = opts.compactOptions();
      return shrinkOverCapMessages(messages, measure, maxChars, {
        ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
        ...(options.archiveEnabled !== undefined ? { archiveEnabled: options.archiveEnabled } : {}),
        ...(options.archiveDir !== undefined ? { archiveDir: options.archiveDir } : {}),
      });
    },
    compactMessages: async (currentMessages, info) => {
      const hasToolResults = currentMessages.some(message => Array.isArray(message.content)
        && message.content.some(block => block.type === 'tool_result'));
      if (hasToolResults) {
        const mixed = compactMixedMessageText(currentMessages, opts.compactOptions(), true);
        return mixed;
      }
      if (measuredProviderRequests === 0 && opts.compactFirstRequest) {
        const first = await opts.compactFirstRequest(currentMessages, info);
        if (first && preservesActiveInstructions(currentMessages, first.messages)) return first;
      }
      const result = await compactLiveMessages(currentMessages, opts.compactOptions());
      return result && preservesActiveInstructions(currentMessages, result.messages) ? result : null;
    },
    compactNext: async (messages, startIndex) => {
      const options = opts.compactOptions();
      if (options.archiveEnabled === false) return null;
      const sessionId = options.sessionId ?? 'default';
      const dir = options.archiveDir ?? getDefaultArchiveDir();
      const archived = inspectArchive(sessionId, dir).entries;
      let index = 0;
      for (let i = 0; i < messages.length; i++) {
        const message = messages[i]!;
        if (!Array.isArray(message.content)) continue;
        for (let j = 0; j < message.content.length; j++) {
          const block = message.content[j]!;
          if (block.type !== 'tool_result') continue;
          const currentIndex = index++;
          if (currentIndex < startIndex) continue;
          // Structured tool results also contribute to the wire cap.
          // Persist their exact JSON before replacing with a reference.
          const original = typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
          if (archived.some(entry => entry.origin.kind === 'tool_result'
            && entry.origin.tool_use_id === block.tool_use_id && entry.replacement === block.content)) continue;
          const contentHash = createHash('sha256').update(original, 'utf16le').digest('hex');
          const replacement = `[Full output (${original.length} chars) saved to: ${archiveReferencePath(sessionId, dir)}] [tool_use_id: ${block.tool_use_id}] [sha256-utf16le: ${contentHash}]`;
          if (!appendArchiveEntry({
            ts: Date.now(), layer: 'tool-output-budget', sessionId,
            origin: { kind: 'tool_result', tool_use_id: block.tool_use_id },
            content: original, replacement,
          }, dir)) continue;
          const content = message.content.slice();
          content[j] = { ...block, content: replacement };
          const candidate = messages.slice();
          candidate[i] = { ...message, content };
          return { messages: candidate, reason: 'archive-tool-result', nextIndex: currentIndex + 1 };
        }
      }
      return null;
    },
    onMeasured: (measurement) => {
      measuredProviderRequests += 1;
      opts.onMeasured?.(measurement);
    },
    ...(opts.onCompacted ? { onCompacted: opts.onCompacted } : {}),
  };
}

/** Cheap pre-send size estimate: JSON chars of the messages plus tool specs.
 *  It tracks the Codex wire body closely (the wire also serializes both). */
export function estimateRequestChars(messages: readonly LLMMessage[], tools: readonly LLMToolSpec[] = []): number {
  try {
    return JSON.stringify(messages).length + (tools.length > 0 ? JSON.stringify(tools).length : 0);
  } catch {
    return 0;
  }
}

/** One-line status text shared by chat.ts and the ACP bridge. */
export function formatRequestSizeStatus(measurement: RequestSizeMeasurement): string {
  return `ctx ${measurement.requestChars.toLocaleString()} chars / ${measurement.maxChars.toLocaleString()}`
    + (measurement.compacted ? ` · compact ${measurement.reason}` : '');
}

// ── REQUEST-SIZE-FLOOR (CEO 11-27 · `eln fed snapshot --anomalies`: TC-H-POOL-2 lost 3 turns in 60 m to
// `llm.request request-size-limit-blocked` — 401 499 · 402 821 · 402 080 chars vs the 400 000 cap; compaction was a no-op
// or still over by ~2k (`archive-tool-result`) and the turn was thrown away). After compaction, a request still over the
// cap is brought under it here instead of failing: the largest tool outputs outside the last `keepTail` input items are
// replaced, one at a time, by a stub that keeps their size and first line (re-runnable). Message text is never touched.

type FloorItem = Record<string, unknown>;
const FLOOR_STUB_MIN_CHARS = 600;

// Only tool outputs: a tool can be re-run, a person's or a model's text cannot be recovered (the fail-closed contract for
// message text stays — `chat-request-size.test.ts` «fails closed without altering large text»).
const textOf = (item: FloorItem): { path: 'output'; size: number } | null =>
  item.type === 'function_call_output' && typeof item.output === 'string' ? { path: 'output', size: item.output.length } : null;

const stubText = (text: string, kind: string): string =>
  `[${kind} held back — over the request size cap · ${text.length.toLocaleString('en-US')} chars · first line: ${text.split('\n', 1)[0]!.slice(0, 160)}] Re-run the tool if you still need it.`;

/**
 * Pure. Stubs the largest tool outputs, never touching the last `keepTail` items or any message text,
 * until `measure(input) <= maxChars`. Returns null when nothing could be stubbed or it still does not fit.
 */
export function floorRequestInput<T extends FloorItem>(input: readonly T[], measure: (input: T[]) => number, maxChars: number, keepTail = 2): { input: T[]; chars: number; stubbed: number } | null {
  const out = [...input];
  let chars = measure(out); let stubbed = 0;
  const candidates = out.map((item, i) => ({ i, t: textOf(item) }))
    .filter((c) => c.i < out.length - keepTail && c.t !== null && c.t.size >= FLOOR_STUB_MIN_CHARS)
    .sort((a, b) => b.t!.size - a.t!.size);
  for (const c of candidates) {
    if (chars <= maxChars) break;
    const item = out[c.i]!;
    out[c.i] = { ...item, output: stubText(item.output as string, 'tool output') };
    stubbed++;
    chars = measure(out);
  }
  return stubbed && chars <= maxChars ? { input: out, chars, stubbed } : null;
}

// ── TURN-REQUEST-SIZE-LOSS (0.3.38 P0 · 11-27 15:27: OP 7 · TC-H-POOL-3 4 · CC-1 3 · POOL-1 3 · POOL-2 3 · CX-6 2 · TUI-D 1 ·
// CC-2 1 turns lost in 60 m to `llm.request request-size-limit-blocked`, 401–406k chars vs the 400k cap, reasons
// `compaction-no-op` / `compaction-still-over-cap:archive-tool-result`). The wire was hundreds of SMALL messages (seat mail,
// short replies): the mixed-text rung only touches texts > 8k, the tool-result rung and the floor only tool outputs — so no
// rung could take anything off. This last rung drops the OLDEST whole messages instead, pair-safe, archived first.

const TRIM_MARKER_PREFIX = '[Earlier conversation held back — over the request size cap · ';

/** Cut points c where messages[0..c) can go without leaving a tool_result whose tool_use went with them. System messages
 *  and everything from the current user turn on (or the last `keepTail`) are never dropped. Ascending. */
function trimCutPoints(messages: readonly LLMMessage[], keepTail: number): number[] {
  const current = currentUserTextIndex(messages as LLMMessage[]);
  const protectFrom = Math.min(current >= 0 ? current : messages.length, Math.max(0, messages.length - keepTail));
  const useAt = new Map<string, number>();
  const resultAt = new Map<string, number>();
  messages.forEach((message, index) => {
    if (!Array.isArray(message.content)) return;
    for (const block of message.content) {
      if (block.type === 'tool_use') useAt.set(block.id, index);
      else if (block.type === 'tool_result') resultAt.set(block.tool_use_id, Math.max(resultAt.get(block.tool_use_id) ?? -1, index));
    }
  });
  const cuts: number[] = [];
  let droppable = 0;
  for (let c = 1; c <= protectFrom; c++) {
    if (messages[c - 1]!.role !== 'system') droppable++;
    if (droppable === 0) continue;
    let safe = true;
    for (const [id, at] of useAt) if (at < c && (resultAt.get(id) ?? -1) >= c) { safe = false; break; }
    for (const [id, at] of resultAt) if (at >= c && (useAt.get(id) ?? Infinity) < c) { safe = false; break; }
    if (safe) cuts.push(c);
  }
  return cuts;
}

function trimmedAt(messages: readonly LLMMessage[], cut: number, marker: string): LLMMessage[] {
  const head = messages.slice(0, cut);
  return [
    ...head.filter(message => message.role === 'system'),
    { role: 'user', content: marker, speaker: 'system' } as LLMMessage,
    ...messages.slice(cut),
  ];
}

/**
 * Drop the fewest oldest messages (whole, tool pairs together) that bring `measure(result) <= targetChars`, replacing
 * them with one marker that names the archive holding them. System messages, the current user turn and the last
 * `keepTail` messages stay. The dropped messages are archived first; no archive (disabled or write failure) → null,
 * nothing changes (fail closed). null also when no cut reaches the target.
 */
function trimCurrentTurnToolPairs(
  messages: readonly LLMMessage[],
  measure: (messages: LLMMessage[]) => number,
  targetChars: number,
  opts: { sessionId: string; dir: string; keepTail: number; listOf: (dropped: readonly LLMMessage[]) => string },
): Promise<{ messages: LLMMessage[]; reason: string; dropped: number } | null> {
  const currentUserIndex = currentUserTextIndex(messages as LLMMessage[]);
  if (currentUserIndex < 0) return Promise.resolve(null);
  const end = Math.max(currentUserIndex + 1, messages.length - opts.keepTail);
  if (end <= currentUserIndex + 1) return Promise.resolve(null);

  const useAt = new Map<string, number>();
  const resultAt = new Map<string, number>();
  for (let i = currentUserIndex + 1; i < end; i++) {
    const message = messages[i]!;
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (message.role === 'assistant' && block.type === 'tool_use') useAt.set(block.id, i);
      if (message.role === 'user' && block.type === 'tool_result') resultAt.set(block.tool_use_id, i);
    }
  }

  const eligibleUseMessages = new Set<number>();
  const eligibleResultMessages = new Set<number>();
  const completeId = (id: string): boolean => useAt.has(id) && resultAt.has(id);
  for (const [id, use] of useAt) {
    const useMessage = messages[use]!;
    const blocks = Array.isArray(useMessage.content) ? useMessage.content : [];
    // Do not remove a message that also carries assistant/user text or image data,
    // or a parallel tool call whose result has not completed yet.
    if (blocks.some(block => block.type === 'tool_use')
      && blocks.every(block => (block.type === 'tool_use' && completeId(block.id)) || block.type === 'text')) eligibleUseMessages.add(use);
  }
  for (const [id, result] of resultAt) {
    const resultMessage = messages[result]!;
    const blocks = Array.isArray(resultMessage.content) ? resultMessage.content : [];
    if (blocks.length > 0 && blocks.every(block => block.type === 'tool_result' && completeId(block.tool_use_id))) eligibleResultMessages.add(result);
  }
  const pairedIds = [...useAt].flatMap(([id, use]) => {
    const result = resultAt.get(id);
    return result !== undefined && eligibleUseMessages.has(use) && eligibleResultMessages.has(result) ? [{ use, result }] : [];
  });
  if (pairedIds.length === 0) return Promise.resolve(null);

  // Connected components keep every tool round whose calls/results share a
  // message together (including parallel calls in one assistant message).
  const parent = new Map<number, number>();
  const find = (value: number): number => {
    const p = parent.get(value);
    if (p === undefined) { parent.set(value, value); return value; }
    if (p === value) return value;
    const root = find(p); parent.set(value, root); return root;
  };
  const union = (a: number, b: number): void => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(rb, ra); };
  for (const pair of pairedIds) union(pair.use, pair.result);
  const components = new Map<number, Set<number>>();
  for (const index of [...eligibleUseMessages, ...eligibleResultMessages]) {
    const root = find(index);
    const component = components.get(root) ?? new Set<number>();
    component.add(index); components.set(root, component);
  }
  const ordered = [...components.values()].sort((a, b) => Math.min(...a) - Math.min(...b));
  const drop = new Set<number>();
  const sessionId = opts.sessionId;
  const dir = opts.dir;
  const build = (candidateDrop: Set<number>): { messages: LLMMessage[]; marker: string; archived: Array<{ index: number; message: LLMMessage }> } => {
    const archived = [...candidateDrop].sort((a, b) => a - b).map(index => ({ index, message: messages[index]! }));
    const done = opts.listOf(archived.map(entry => entry.message));
    const marker = `${TRIM_MARKER_PREFIX}${archived.length} completed tool message(s) · ${JSON.stringify(archived).length.toLocaleString('en-US')} chars · saved to: ${archiveReferencePath(sessionId, dir)}] Re-run a tool or read the archive if you need them.${done ? `\n${done}` : ''}`;
    const compacted: LLMMessage[] = [];
    for (let i = 0; i < messages.length; i++) {
      compacted.push(messages[i]!);
      if (i === currentUserIndex) compacted.push({ role: 'user', content: marker, speaker: 'system' } as LLMMessage);
      if (candidateDrop.has(i)) compacted.pop();
    }
    return { messages: compacted, marker, archived };
  };

  for (const component of ordered) {
    for (const index of component) drop.add(index);
    const candidate = build(drop);
    if (measure(candidate.messages) > targetChars || !preservesActiveInstructions(messages as LLMMessage[], candidate.messages)) continue;
    if (!appendArchiveEntry({
      ts: Date.now(), layer: 'truncate-proportional', sessionId,
      origin: { kind: 'truncated_tail', messageIndex: currentUserIndex + 1 },
      content: JSON.stringify(candidate.archived), replacement: candidate.marker,
    }, dir)) return Promise.resolve(null);
    return Promise.resolve({ messages: candidate.messages, reason: 'trim-current-turn-tool-pairs', dropped: drop.size });
  }
  return Promise.resolve(null);
}

export async function trimOldestMessages(
  messages: readonly LLMMessage[],
  measure: (messages: LLMMessage[]) => number,
  targetChars: number,
  opts: { sessionId?: string; archiveEnabled?: boolean; archiveDir?: string; keepTail?: number } = {},
): Promise<{ messages: LLMMessage[]; reason: string; dropped: number } | null> {
  if (opts.archiveEnabled === false) return null;
  // The steps already done stay as a list in the marker, unless nothing fits with it: a list never costs the turn.
  return await trimOldestWith(messages, measure, targetChars, opts, doneSoFar) ?? trimOldestWith(messages, measure, targetChars, opts, () => '');
}

async function trimOldestWith(
  messages: readonly LLMMessage[],
  measure: (messages: LLMMessage[]) => number,
  targetChars: number,
  opts: { sessionId?: string; archiveDir?: string; keepTail?: number },
  listOf: (dropped: readonly LLMMessage[]) => string,
): Promise<{ messages: LLMMessage[]; reason: string; dropped: number } | null> {
  const sessionId = opts.sessionId ?? 'default';
  const dir = opts.archiveDir ?? getDefaultArchiveDir();
  const cuts = trimCutPoints(messages, opts.keepTail ?? 2);
  if (cuts.length > 0) {
    const markerFor = (cut: number): string => {
      const dropped = messages.slice(0, cut).filter(message => message.role !== 'system');
      const chars = JSON.stringify(dropped).length;
      const done = listOf(dropped);
      return `${TRIM_MARKER_PREFIX}${dropped.length} message(s) · ${chars.toLocaleString('en-US')} chars · saved to: ${archiveReferencePath(sessionId, dir)}] Ask for them or read the archive if you need them.${done ? `\n${done}` : ''}`;
    };
    // Monotone: a later cut drops more. Binary search the first cut that fits.
    const fits = (cut: number) => measure(trimmedAt(messages, cut, markerFor(cut))) <= targetChars;
    if (fits(cuts[cuts.length - 1]!)) {
      let lo = 0; let hi = cuts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (fits(cuts[mid]!)) hi = mid; else lo = mid + 1;
      }
      const cut = cuts[lo]!;
      const marker = markerFor(cut);
      const droppedMessages = messages.slice(0, cut).filter(message => message.role !== 'system');
      if (!appendArchiveEntry({
        ts: Date.now(), layer: 'truncate-proportional', sessionId,
        origin: { kind: 'truncated_tail', messageIndex: 0 },
        content: JSON.stringify(droppedMessages), replacement: marker,
      }, dir)) return null;
      return { messages: trimmedAt(messages, cut, marker), reason: 'trim-oldest', dropped: droppedMessages.length };
    }
  }
  // Single-turn tool loops put the current user prompt near the front, so the
  // historical prefix cut cannot reach their completed tool rounds. Only this
  // fallback may discard those rounds, pair-safely, and it archives first.
  return trimCurrentTurnToolPairs(messages, measure, targetChars, { sessionId, dir, keepTail: opts.keepTail ?? 2, listOf });
}


function heldBackLine(kind: 'tool output' | 'earlier text', text: string, sessionId: string, dir: string): string {
  const first = text.split('\n', 1)[0]!.slice(0, 160);
  if (kind === 'tool output') {
    return `[tool output held back — over the request size cap · ${text.length.toLocaleString('en-US')} chars · first line: ${first}] Re-run the tool if you still need it.`;
  }
  return `[earlier text held back — over the request size cap · ${text.length.toLocaleString('en-US')} chars · first line: ${first} · saved to: ${archiveReferencePath(sessionId, dir)}] Ask for it or read the archive if you need it.`;
}

/**
 * Last rung for COMPACT-OVERCAP-ARCHIVE-TOOL-RESULT. Compaction is a no-op when every text is under 8k, and
 * trim-to-70% returns null when the current turn's assistant text (not tool output) is what keeps the wire
 * over the cap — the 12-05 incidents were only 2.6k and 4.1k over, with tool results already small.
 * Archive and replace the largest non-protected tool results, then texts, until `measure <= maxChars`.
 * System, the current user turn, and the last `keepTail` messages stay whole. null when nothing archived
 * could fit (fail closed).
 */
export async function shrinkOverCapMessages(
  messages: readonly LLMMessage[],
  measure: (messages: LLMMessage[]) => number,
  maxChars: number,
  opts: { sessionId?: string; archiveEnabled?: boolean; archiveDir?: string; keepTail?: number } = {},
): Promise<{ messages: LLMMessage[]; reason: string; shrunk: number } | null> {
  if (opts.archiveEnabled === false) return null;
  if (measure(messages as LLMMessage[]) <= maxChars) return null;
  const sessionId = opts.sessionId ?? 'default';
  const dir = opts.archiveDir ?? getDefaultArchiveDir();
  const keepTail = opts.keepTail ?? 2;
  const current = currentUserTextIndex(messages as LLMMessage[]);
  const protectedIndex = (index: number) => messages[index]!.role === 'system' || index === current || index >= messages.length - keepTail;
  const out: LLMMessage[] = messages.map(message => (
    Array.isArray(message.content)
      ? { ...message, content: message.content.map(block => ({ ...block })) }
      : { ...message }
  ));
  type Cand = { index: number; block?: number; kind: 'tool' | 'text'; size: number; raw: string; toolUseId?: string };
  const candidates: Cand[] = [];
  out.forEach((message, index) => {
    if (protectedIndex(index) || holdsDoneList(message)) return;
    if (typeof message.content === 'string') {
      if (message.content.length >= FLOOR_STUB_MIN_CHARS) candidates.push({ index, kind: 'text', size: message.content.length, raw: message.content });
      return;
    }
    message.content.forEach((block, blockIndex) => {
      if (block.type === 'tool_result') {
        const raw = typeof block.content === 'string' ? block.content : JSON.stringify(block.content);
        if (raw.length >= FLOOR_STUB_MIN_CHARS) candidates.push({ index, block: blockIndex, kind: 'tool', size: raw.length, raw, toolUseId: block.tool_use_id });
      } else if (block.type === 'text' && block.text.length >= FLOOR_STUB_MIN_CHARS) {
        candidates.push({ index, block: blockIndex, kind: 'text', size: block.text.length, raw: block.text });
      }
    });
  });
  candidates.sort((a, b) => (a.kind === b.kind ? b.size - a.size : a.kind === 'tool' ? -1 : 1));
  let shrunk = 0;
  let toolShrunk = 0;
  let chars = measure(out);
  for (const candidate of candidates) {
    if (chars <= maxChars) break;
    const stub = heldBackLine(candidate.kind === 'tool' ? 'tool output' : 'earlier text', candidate.raw, sessionId, dir);
    if (stub.length >= candidate.raw.length) continue;
    const archived = appendArchiveEntry({
      ts: Date.now(),
      layer: candidate.kind === 'tool' ? 'tool-output-budget' : 'truncate-proportional',
      sessionId,
      origin: candidate.kind === 'tool'
        ? { kind: 'tool_result', tool_use_id: candidate.toolUseId, messageIndex: candidate.index }
        : { kind: 'truncated_tail', messageIndex: candidate.index },
      content: candidate.raw,
      replacement: stub,
    }, dir);
    if (!archived) continue;
    const message = out[candidate.index]!;
    if (typeof message.content === 'string') {
      out[candidate.index] = { ...message, content: stub };
    } else {
      const content = message.content.slice();
      const block = content[candidate.block!]!;
      if (block.type === 'tool_result') {
        content[candidate.block!] = { ...block, content: stub };
      } else if (block.type === 'text') {
        content[candidate.block!] = { ...block, text: stub };
      } else {
        continue;
      }
      out[candidate.index] = { ...message, content };
    }
    shrunk++;
    if (candidate.kind === 'tool') toolShrunk++;
    chars = measure(out);
  }
  if (shrunk === 0 || chars > maxChars) return null;
  return {
    messages: out,
    reason: toolShrunk === shrunk ? 'archive-tool-result' : 'shrink-over-cap-text',
    shrunk,
  };
}
