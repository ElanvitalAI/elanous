// /compact — Phase WF6.
//
// Summarises the current conversation via an LLM call, appends the
// summary to MEMORY.md's "Recent work" section, and returns a compact
// handle the dashboard uses to reset chat.history and seed the next
// session. Also called by ExitPlanMode's "handoff" path to transfer
// the drafted plan into a fresh session.

import { streamLLM, type LLMMessage } from '../llm.js';
import { redactSecretText, redactSecrets } from '../debug/secret-redaction.js';
import { outcomesIn, withoutDoneList } from './done-so-far.js';
import { truncateProportional } from './truncate-proportional.js';
import { requestSizePolicy } from '../session/request-size-guard.js';

const COMPACT_SYSTEM_PROMPT = `
You are performing a CONTEXT CHECKPOINT COMPACTION for another agent
that will resume this work.

First, think in a private <analysis>...</analysis> scratchpad about
the transcript's true goal, constraints, discoveries, and unfinished
work. Then emit only the final compact summary. Do not mention the
scratchpad.

Write the final summary in plain text with exactly these sections:

## Goal
- what the user asked for, including scope changes or constraints

## Instructions
- explicit user preferences, approvals, prohibitions, or process rules

## CEO instructions (verbatim)
- every instruction the CEO (the human, <human from="CEO">) gave that still stands, quoted word for word with its
  time when known. Never paraphrase and never mark a standing directive as done because time passed. "- none" if none.

## Who's who
- each correspondent (the CEO, seats such as OP · TC · RES · JUD, agents, systems) · their role · what they own or
  are waiting on from us. Mail from seats is information or a request from that seat, not the CEO's words.

## World
- organization (structure, kingdoms, who reports to whom), release (current version, cut/publish times, holds),
  board (open cells, PRs, landings) — the facts needed to act without re-reading the transcript.

## Discoveries
- facts learned from reading code, docs, tool output, or debugging

## Accomplished
- concrete work already completed, including files edited or decisions made

## In progress / next steps
- the work underway when the transcript ends, and the very next concrete step

## Commitments
- promises still open: what · to whom (the user, a seat, a PR) · by when — scheduled wakeups, reports owed,
  replies promised. Write "- none" when there are none.

## Relevant files / directories
- short path-oriented list with why each matters

Rules:
- Be concise and resume-oriented.
- No preamble, no markdown code fences, no meta commentary.
- Preserve important exact strings only when they matter for continuing.
`.trim();

export interface CompactOptions {
  /** How many trailing turns to keep after summarisation (besides the
   *  system messages which are always preserved). 0 = no raw turns
   *  kept, only the summary. Default 2 so the last user + assistant
   *  pair remains in-context for continuity. */
  preserveLastN?: number;
  /** Override the summariser's target model. When omitted, the same
   *  provider the chat loop is using picks up. */
  model?: string;
  /** Maximum milliseconds to wait for the summary — the call is aborted and
   *  `compact summarise timed out` is thrown; callers decide whether to
   *  abort /compact or proceed without a summary. Default 45s. */
  timeoutMs?: number;
}

export interface CompactResult {
  summary: string;
  /** How many source turns were folded in. */
  sourceTurns: number;
}

export interface CompactPartialOptions extends CompactOptions {
  /** Inclusive history index through which messages are compacted. */
  upToIndex: number;
}

export function getCompactSystemPrompt(): string {
  return COMPACT_SYSTEM_PROMPT;
}

/**
 * OP-LONG-SESSION-COMPACT (O4) — longest rendering of one tool call's arguments in the transcript. A promise often lives
 * only in a call (ScheduleWakeup reason · `eln msg post …`); dropping calls dropped it from the summary.
 * Source: one wakeup reason or one msg post command fits; tool results stay out (they are the bloat).
 */
export const COMPACT_TOOL_CALL_ARGS_MAX = 200;

function renderToolCall(block: { name?: unknown; input?: unknown }): string {
  let args = '';
  // JUD #38613 ⓒ-2: redact the STRUCTURE first — after JSON.stringify a newline is the two characters `\n`, so a secret
  // at the start of the second line of a multi-line command (`\nSERVICE_TOKEN=…` · `\nsk-…`) was no longer at a word
  // boundary and slipped past the text rules.
  try { args = JSON.stringify(redactSecrets(block.input ?? {})) ?? ''; } catch { args = ''; }
  // JUD #38613 ⓒ: tool arguments carry tokens (a Bash `curl -H "Authorization: Bearer …"`, `GH_TOKEN=…`, a URL with
  // user:password@) and the summary is written to disk (plan-mode handoff → MEMORY.md). Redact BEFORE the cut, so a
  // secret split by the cap is not left half-visible.
  args = redactSecretText(args).replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s\/@:"]+:[^\s\/@"]+@/gi, '$1***@');
  if (args.length > COMPACT_TOOL_CALL_ARGS_MAX) args = `${args.slice(0, COMPACT_TOOL_CALL_ARGS_MAX)}…`;
  return `[tool ${String(block.name ?? '?')}] ${args}`;
}

/** The summary of an earlier shortening. A history shortened twice must not forget what the first summary kept. */
function isEarlierSummary(m: LLMMessage): boolean {
  return m.role === 'system' && typeof m.content === 'string' && m.content.startsWith('<context_summary>');
}

export function buildCompactTranscript(
  history: readonly LLMMessage[],
): string {
  const outcomes = outcomesIn(history);
  // How a step ended goes with it. Its answer stays out, and a summary then said that nothing could be confirmed.
  const ended = (id: string): string => { const outcome = outcomes.get(id); return outcome === undefined ? '' : ` → ${outcome || 'done'}`; };
  return history
    .filter((m) => m.role !== 'system' || isEarlierSummary(m))
    .map((m) => {
      if (m.role === 'system') return `EARLIER SUMMARY (all that is left of what came before this transcript; carry over everything in it that still holds): ${withoutDoneList(m.content as string)}`;
      const content = typeof m.content === 'string'
        ? m.content
        : (m.content as any[])
          .filter((b) => b?.type === 'text' || b?.type === 'tool_use')
          .map((b) => (b?.type === 'tool_use' ? `${renderToolCall(b)}${ended(b.id)}` : (b as any).text))
          .join('\n');
      return `${m.role.toUpperCase()}: ${content}`;
    })
    .join('\n\n');
}

/** TURN-REQUEST-SIZE-LOSS — the transcript the summarizer is sent, held to `chat.requestSize.summaryInputMaxChars`
 *  (head 20 % · tail 80 % · the middle replaced by a marker). An unbounded 855k-char transcript timed out or overflowed
 *  the model's window (11-27 OP session: `compact summarise timed out` / `context_length_exceeded`), so compaction
 *  never landed and the record kept growing until the turn itself hit the request cap. */
export function boundedCompactTranscript(history: readonly LLMMessage[]): string {
  return truncateProportional({ text: buildCompactTranscript(history), maxChars: requestSizePolicy().summaryInputMaxChars });
}

export function stripCompactScratchpad(text: string): string {
  return text.replace(/<analysis>[\s\S]*?<\/analysis>\s*/gi, '').trim();
}

function nonSystemCount(history: readonly LLMMessage[]): number {
  return history.filter((m) => m.role !== 'system').length;
}

async function compactHistorySlice(
  history: readonly LLMMessage[],
  opts: CompactOptions = {},
): Promise<CompactResult> {
  const sourceTurns = nonSystemCount(history);
  if (sourceTurns === 0) {
    return { summary: '', sourceTurns: 0 };
  }

  const textTurns = boundedCompactTranscript(history);
  const req: LLMMessage[] = [
    { role: 'system', content: COMPACT_SYSTEM_PROMPT },
    { role: 'user', content: `Transcript to summarise:\n\n${textTurns}` },
  ];

  let text = '';
  // SESSION-ROTATE-ON-COMPACT-FAIL — the deadline aborts the call. It used to be checked only after the stream ended,
  // so a summary that took 60–100 s (11-29 OP: 88K-token input on gpt-6.1-sol/terra) was produced in full, paid for,
  // and then thrown away as «timed out» — 54 of 54 rotations in 24 h.
  const timeoutMs = opts.timeoutMs ?? 45_000;
  const abort = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { timedOut = true; abort.abort(); reject(new Error('compact summarise timed out')); }, timeoutMs);
  });
  try {
    // usageSite = upkeep: a spend-policy stop never blocks compaction (contexts would grow without bound).
    text = await Promise.race([streamLLM(req, () => { /* no live echo */ }, {
      ...(opts.model ? { model: opts.model } : {}),
      usageSite: 'compact-summary',
      signal: abort.signal,
    }), deadline]);
  } catch (err) {
    if (timedOut) throw new Error('compact summarise timed out');
    throw new Error(`compact summarise failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }

  return { summary: stripCompactScratchpad(text), sourceTurns };
}

export async function compactConversation(
  history: readonly LLMMessage[],
  opts: CompactOptions = {},
): Promise<CompactResult> {
  return compactHistorySlice(history, opts);
}

export async function compactConversationPartial(
  history: readonly LLMMessage[],
  opts: CompactPartialOptions,
): Promise<CompactResult> {
  if (opts.upToIndex < 0) {
    return { summary: '', sourceTurns: 0 };
  }
  return compactHistorySlice(history.slice(0, opts.upToIndex + 1), opts);
}
