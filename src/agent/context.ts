import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { LLMMessage } from '../llm/types.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import type { ContextStrategy } from '../agent-substrate/context-strategy.js';
import { resolveAutoCompactWindow } from '../compact/auto.js';
import { appendArchiveEntry, recoverToolOutputChunk } from '../compact/archive.js';
import { estimateMessagesTokens } from '../tokens.js';
import { truncateOutput } from '../output-truncation.js';
import { debug } from '../debug/log.js';

const MARKER = '[subagent checkpoint]\n';
export const CONTEXT_TOOL = 'SubagentContext';
const fields = ['plan', 'decisions', 'openFiles', 'tests'] as const;
export const contextTool: LLMToolSpec = {
  name: CONTEXT_TOOL,
  description: 'Save task state before major work: plan, decisions, openFiles, tests (strings). Read archived context/output with handle, offset, limit. Saved state survives compaction; report test evidence, never infer passing tests.',
  parameters: { type: 'object', properties: {
    plan: { type: 'string' }, decisions: { type: 'string' }, openFiles: { type: 'string' }, tests: { type: 'string' },
    handle: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' },
  } },
};

function policy() {
  const raw = parse(readFileSync(new URL('../../graphs/policies/subagent-context.yaml', import.meta.url), 'utf8'));
  const clamp = (key: string, min: number, max: number) => {
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key])) throw new Error(`Invalid subagent context policy: ${key}`);
    return Math.max(min, Math.min(max, raw[key]));
  };
  return { ratio: clamp('trigger_ratio', 0.1, 0.9), recentShare: clamp('recent_share', 0, 0.5), stateChars: Math.floor(clamp('state_chars', 256, 16000)),
    outputChars: Math.floor(clamp('output_chars', 1024, 50000)) };
}

export interface SubagentContextState { readonly plan: string; readonly decisions: string; readonly openFiles: string; readonly tests: string; readonly compactions: number }
/** What a subagent recorded about its own work, read from its live history · null before its first step. */
export function subagentContextState(messages: readonly LLMMessage[]): SubagentContextState | null {
  const m = messages.find(x => x.role === 'system' && typeof x.content === 'string' && x.content.startsWith(MARKER));
  return m ? JSON.parse(String(m.content).slice(MARKER.length)) as SubagentContextState : null;
}

/** Where the last whole steps begin that fit in `room` tokens. A step is an answer of the brain with the results of its tools, so no result is ever
 *  left without its call. */
function recentFrom(history: readonly LLMMessage[], room: number): number {
  let from = history.length, tokens = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    tokens += estimateMessagesTokens([history[i]!]);
    if (tokens > room) break;
    if (history[i]!.role === 'assistant') from = i;
  }
  return from;
}

/** One capsule owns its checkpoint and archive namespace. No summary-model call or second transcript in memory. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'RunShell', 'PowerShell']);

export function createSubagentContext(sessionId: string, messages: LLMMessage[]) {
  const p = policy();
  let checkpoint = messages.find(m => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith(MARKER));
  const state = checkpoint ? JSON.parse(String(checkpoint.content).slice(MARKER.length)) : {
    instructions: 'Before major work, save plan, decisions, openFiles and tests with SubagentContext. After compaction read the latest archive if evidence is needed.',
    plan: 'Not recorded; follow the task instructions.', decisions: 'Not recorded.', openFiles: 'Not recorded.', tests: 'Not run.', compactions: 0,
  };
  if (!checkpoint) {
    checkpoint = { role: 'system', content: '', cacheVolatile: true };
    messages.push(checkpoint);
  }
  const refresh = () => { checkpoint!.content = MARKER + JSON.stringify(state); };
  refresh();
  const archive = (handle: string, content: string) => appendArchiveEntry({
    ts: Date.now(), layer: 'tool-output-budget', sessionId,
    origin: { kind: 'tool_result', tool_use_id: handle }, content,
    replacement: `Use ${CONTEXT_TOOL} with handle=${handle}, offset=0, limit=5000.`,
  });
  const dispatch = async (args: Record<string, unknown>) => {
    if (typeof args.handle === 'string') return recoverToolOutputChunk(sessionId, args.handle,
      (args.offset ?? 0) as number, (args.limit ?? 5000) as number);
    if (!fields.every(key => typeof args[key] === 'string') ||
        fields.reduce((n, key) => n + String(args[key] ?? '').length, 0) > p.stateChars) {
      return { ok: false, error: `Supply all four state strings within ${p.stateChars} characters; previous checkpoint retained.` };
    }
    for (const key of fields) state[key] = args[key];
    refresh();
    debug.log('agent.context', 'checkpoint', { taskId: sessionId, compactions: state.compactions });
    return { ok: true };
  };
  /** A shell result holds its text twice, as stdout/stderr and as `output`. The body gets it once, so the limit counts what it reads.
   *  Only a stream `output` holds letter for letter goes, and only from the shell: another tool may mean something else by these names. */
  const once = (result: unknown, tool?: string): unknown => {
    if (!SHELL_TOOLS.has(tool ?? '') || !result || typeof result !== 'object' || Array.isArray(result)) return result;
    const { output, ...rest } = result as Record<string, unknown>;
    if (typeof output !== 'string') return result;
    for (const key of ['stdout', 'stderr']) if (typeof rest[key] === 'string' && output.includes(rest[key] as string)) delete rest[key];
    return { ...rest, output };
  };
  const truncate = (given: unknown, tool?: string) => {
    const result = once(given, tool);
    const text = typeof result === 'string' ? result : JSON.stringify(result) ?? 'null';
    if (text.length <= p.outputChars) return result;
    const handle = `output-${randomUUID()}`;
    if (!archive(handle, text)) {
      debug.log('agent.context', 'output-archive-failed', { taskId: sessionId });
      return result;
    }
    const capped = truncateOutput(text, { toolName: 'subagent-output', inlineLimit: p.outputChars,
      headBytes: Math.floor(p.outputChars / 2), tailBytes: Math.floor(p.outputChars / 4) });
    return `${capped.output}\n[Full output: ${CONTEXT_TOOL} handle=${handle}, offset=0, limit=5000]`;
  };
  const strategy: ContextStrategy = {
    async compact(history, ctx) {
      const beforeTokens = estimateMessagesTokens(history);
      const window = resolveAutoCompactWindow(ctx.model);
      const usedTokens = Math.max(beforeTokens, ctx.observedInputTokens ?? 0);
      const base = { fired: usedTokens >= window * p.ratio, messages: history, reduced: false, escalated: false,
        ratio: usedTokens / window, usedTokens, beforeTokens, afterTokens: beforeTokens };
      if (!base.fired) return base;
      // Keep instructions verbatim; archive complete tool rounds together, never leave orphan results.
      // The last steps stay as they are. Without them a body that had saved no notes began again: on 12-26 one read for 191 turns, was cut back to its
      // task 13 times and changed nothing.
      const recent = recentFrom(history, window * p.recentShare);
      const keep = history.flatMap((m, i) => {
        if (m.role === 'system' || i >= recent) return [m];
        if (m.role !== 'user') return [];
        if (typeof m.content === 'string' || !m.content.some(b => b.type === 'tool_result')) return [m];
        const content = m.content.filter(b => b.type !== 'tool_result');
        return content.length ? [{ ...m, content }] : [];
      });
      const removed = history.filter(m => !keep.includes(m));
      if (!removed.length) return base;
      const content = JSON.stringify(removed);
      const handle = `context-${state.compactions + 1}-${createHash('sha256').update(content).digest('hex').slice(0, 12)}`;
      const next = { ...state, compactions: state.compactions + 1, history: `Latest archive: ${handle}. Read with ${CONTEXT_TOOL}; older handles are in archived checkpoints.` };
      const candidate = keep.filter(m => !(typeof m.content === 'string' && m.content.startsWith(MARKER)));
      candidate.push({ role: 'system', content: MARKER + JSON.stringify(next), cacheVolatile: true });
      const afterTokens = estimateMessagesTokens(candidate);
      if (afterTokens >= beforeTokens) return base;
      // Include the prior checkpoint to form a recoverable chain across any number of compactions.
      if (!archive(handle, JSON.stringify({ checkpoint: state, messages: removed }))) {
        debug.log('agent.context', 'archive-failed', { taskId: sessionId });
        throw new Error('Subagent context archive failed; history retained');
      }
      Object.assign(state, next);
      refresh();
      candidate[candidate.length - 1] = checkpoint!;
      debug.log('agent.context', 'compacted', { taskId: sessionId, count: state.compactions, beforeTokens, afterTokens, handle });
      return { ...base, messages: candidate, reduced: true, afterTokens };
    },
  };
  const rebind = (history: LLMMessage[]) => {
    checkpoint = history.find(m => m.role === 'system' && typeof m.content === 'string' && m.content.startsWith(MARKER)) ?? checkpoint;
    refresh();
  };
  return { dispatch, truncate, strategy, rebind };
}
