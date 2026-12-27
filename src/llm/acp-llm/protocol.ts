// ACP-NATIVE-LLM — every protocol-shaped read of the LLM adapter lives here:
// session updates → normalized call events, permission request → decision,
// prompt usage → LLMUsage. ACP v1 today (agy 1.5.20 and claude-agent-acp
// 0.81.2 both answer protocolVersion 1); moving to v2 (FU ACP-SDK-UPGRADE-V2)
// should touch this file and the shared AcpAgent client only.
import type { LLMUsage } from '../../prompt-cache/types.js';

export type AcpCallEvent =
  | { type: 'text'; delta: string }
  | { type: 'thought' }
  | { type: 'tool'; id: string; status: string | null; label: string | null; mcp?: AcpMcpCall }
  | { type: 'usage_window'; used: number; size: number }
  | { type: 'rate_limit'; status: string; resetAt?: string; utilization?: number }
  | { type: 'ignored'; update: string };

/** One MCP tool call named structurally (server ⊕ tool) — agy ≥ 1.5.27 shape, see `mcpCallOf`. */
export interface AcpMcpCall { readonly server: string; readonly tool: string }

function rec(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** One `session/update` payload (v1 `params.update`) → the events the LLM adapter cares about. */
export function readSessionUpdate(update: unknown): AcpCallEvent[] {
  const u = rec(update);
  const kind = typeof u?.sessionUpdate === 'string' ? u.sessionUpdate : '';
  if (!u) return [];
  switch (kind) {
    case 'agent_message_chunk': {
      const c = rec(u.content);
      return c?.type === 'text' && typeof c.text === 'string' && c.text ? [{ type: 'text', delta: c.text }] : [];
    }
    case 'agent_thought_chunk': return [{ type: 'thought' }];
    case 'tool_call':
    case 'tool_call_update': {
      if (typeof u.toolCallId !== 'string') return [];
      const mcp = mcpCallOf(u.rawInput ?? u.args);
      return [{ type: 'tool', id: u.toolCallId, status: typeof u.status === 'string' ? u.status : null, label: toolLabelOf(u), ...(mcp ? { mcp } : {}) }];
    }
    case 'usage_update': {
      const out: AcpCallEvent[] = [];
      if (typeof u.used === 'number' && Number.isSafeInteger(u.used) && u.used >= 0 && typeof u.size === 'number' && Number.isSafeInteger(u.size) && u.size > 0) out.push({ type: 'usage_window', used: u.used, size: u.size });
      // claude-agent-acp carries the subscription window here (captured 12-03: status allowed_warning · utilization 0.37 · resetsAt epoch-s).
      const limit = rec(rec(u._meta)?.['_claude/rateLimit']);
      if (limit && typeof limit.status === 'string') {
        const resetsAt = typeof limit.resetsAt === 'number' ? new Date(limit.resetsAt * 1000).toISOString() : undefined;
        out.push({ type: 'rate_limit', status: limit.status, ...(resetsAt ? { resetAt: resetsAt } : {}), ...(typeof limit.utilization === 'number' ? { utilization: limit.utilization } : {}) });
      }
      return out;
    }
    default: return [{ type: 'ignored', update: kind }];
  }
}

/** What names a tool call in an update or permission request: claude's `_meta.claudeCode.toolName`, else the title. */
export function toolLabelOf(toolCall: Record<string, unknown> | undefined, meta?: unknown): string | null {
  const claude = rec(rec(meta ?? toolCall?._meta)?.claudeCode);
  if (typeof claude?.toolName === 'string') return claude.toolName;
  return typeof toolCall?.title === 'string' ? toolCall.title : null;
}

/** CAPSULE-CHILD-BRAIN-LEASE (12-09 minim5 · msb1 live, agy 1.5.27): agy stopped titling an MCP call «Run mcp_<server>_<tool>»
 *  — the call is now `name: "call_mcp_tool"` · title «MCP Tool <tool>» · `rawInput` (= `args`)
 *  `{ ServerName, ToolName, Arguments }`. Every one of our MCP tools then read as a vendor tool and was refused: 89 capsule
 *  implement children ended «tool calls 0» on a signed-in, answering agy. The structured names are read here (null when absent). */
export function mcpCallOf(rawInput: unknown): AcpMcpCall | null {
  const r = rec(rawInput);
  const server = r?.ServerName ?? r?.serverName;
  const tool = r?.ToolName ?? r?.toolName;
  return typeof server === 'string' && server && typeof tool === 'string' && tool ? { server, tool } : null;
}

/** Steering extension request (claude-agent-acp advertises it as initialize `_meta.steering.supported`). */
export const ACP_STEERING_METHOD = '_session/steering';

/** A rate-limit report that means «this call will not be served». */
export function rateLimitRejected(status: string): boolean {
  return /^(rejected|blocked|exceeded)$/i.test(status);
}

/** PromptResponse.usage (v1) / idle `state_update.usage` (v2) → LLMUsage (unknown fields ignored). */
export function readPromptUsage(usage: unknown, model: string | undefined, stopReason: string | undefined): LLMUsage | undefined {
  const u = rec(usage);
  if (!u) return undefined;
  const n = (key: string): number | undefined => (typeof u[key] === 'number' ? u[key] as number : undefined);
  const out: LLMUsage = {};
  if (model) out.model = model;
  const input = n('inputTokens'); if (input !== undefined) out.inputTokens = input;
  const output = n('outputTokens'); if (output !== undefined) out.outputTokens = output;
  const read = n('cachedReadTokens'); if (read !== undefined) out.cacheReadInputTokens = read;
  const write = n('cachedWriteTokens'); if (write !== undefined) out.cacheCreationInputTokens = write;
  const thought = n('thoughtTokens'); if (thought !== undefined) out.reasoningOutputTokens = thought;
  if (stopReason) out.stopReason = stopReason;
  return out;
}
