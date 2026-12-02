export interface LlmToolCall {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export type LlmToolInvocationResult =
  | { readonly ok: true; readonly output: unknown }
  | {
      readonly ok: false;
      readonly code: 'tool-not-allowed' | 'tool-budget-exceeded' | 'tool-execution-failed';
      readonly error: string;
    };

export type LlmToolExecutor = (
  tool: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<unknown> | unknown;

export interface LlmToolTraceEntry {
  readonly index: number;
  readonly tool: string;
  readonly allowed: boolean;
  readonly ok: boolean;
  readonly code?: 'tool-not-allowed' | 'tool-budget-exceeded' | 'tool-execution-failed';
}

export interface BoundedLlmToolRuntime {
  readonly allowedTools: ReadonlySet<string>;
  readonly maxToolCalls: number;
  callsMade(): number;
  remainingCalls(): number;
  trace(): readonly LlmToolTraceEntry[];
  invoke(call: LlmToolCall): Promise<LlmToolInvocationResult>;
}

const TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9._:-]{0,63}$/;

export function validateAllowedToolList(
  allowedTools: unknown,
): { ok: true; tools: string[] } | { ok: false; error: string } {
  if (!Array.isArray(allowedTools) || allowedTools.length === 0) {
    return { ok: false, error: 'agent node requires a non-empty allowedTools list' };
  }
  const seen = new Set<string>();
  const tools: string[] = [];
  for (const raw of allowedTools) {
    if (typeof raw !== 'string' || !TOOL_NAME_PATTERN.test(raw)) {
      return { ok: false, error: `invalid allowed tool name: ${String(raw)}` };
    }
    if (seen.has(raw)) {
      return { ok: false, error: `duplicate allowed tool name: ${raw}` };
    }
    seen.add(raw);
    tools.push(raw);
  }
  return { ok: true, tools };
}

/** Fail-closed bounded tool runtime enforcing allowlist and finite call cap for agent LLM nodes. */
export function createBoundedLlmToolRuntime(options: {
  readonly allowedTools: readonly string[];
  readonly maxToolCalls: number;
  readonly execute: LlmToolExecutor;
}): BoundedLlmToolRuntime {
  const checked = validateAllowedToolList(options.allowedTools);
  if (!checked.ok) throw new Error(checked.error);
  if (!Number.isSafeInteger(options.maxToolCalls) || options.maxToolCalls < 1) {
    throw new Error('maxToolCalls must be a positive safe integer');
  }
  const allowedSet = new Set(checked.tools);
  const history: LlmToolTraceEntry[] = [];
  let executedCount = 0;

  return {
    allowedTools: allowedSet,
    maxToolCalls: options.maxToolCalls,
    callsMade: () => executedCount,
    remainingCalls: () => Math.max(0, options.maxToolCalls - executedCount),
    trace: () => [...history],
    async invoke(call: LlmToolCall): Promise<LlmToolInvocationResult> {
      const index = history.length;
      if (!call || typeof call.tool !== 'string' || !allowedSet.has(call.tool)) {
        const entry: LlmToolTraceEntry = {
          index,
          tool: String(call?.tool ?? ''),
          allowed: false,
          ok: false,
          code: 'tool-not-allowed',
        };
        history.push(entry);
        return {
          ok: false,
          code: 'tool-not-allowed',
          error: `tool is not in node allowlist: ${String(call?.tool ?? '')}`,
        };
      }
      if (executedCount >= options.maxToolCalls) {
        const entry: LlmToolTraceEntry = {
          index,
          tool: call.tool,
          allowed: true,
          ok: false,
          code: 'tool-budget-exceeded',
        };
        history.push(entry);
        return {
          ok: false,
          code: 'tool-budget-exceeded',
          error: `tool call budget (${options.maxToolCalls}) exceeded`,
        };
      }
      executedCount += 1;
      try {
        const output = await options.execute(call.tool, call.args ?? {});
        history.push({ index, tool: call.tool, allowed: true, ok: true });
        return { ok: true, output };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        history.push({
          index,
          tool: call.tool,
          allowed: true,
          ok: false,
          code: 'tool-execution-failed',
        });
        return { ok: false, code: 'tool-execution-failed', error: message };
      }
    },
  };
}
