import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { runUnionDocument } from '../../kit/union-spec/document.js';
import type { ToolRuntimeContext } from '../../tool-runtime/types.js';
import { dispatchAgent } from './agent.js';

export const workTogetherSpec: LLMToolSpec = {
  name: 'work_together',
  description: 'Run a bounded Union document with subagent bodies. The document is planned and executed through runPattern; it never grants new permissions.',
  parameters: {
    type: 'object', required: ['document'], additionalProperties: false,
    properties: { document: { type: 'string', description: 'Complete elanous/v1 Union YAML document.' }, budget_minutes: { type: 'number', minimum: 1 } },
  },
};

export function buildWorkTogetherChildTools(context: ToolRuntimeContext, depth: number): {
  hostTools?: LLMToolSpec[];
  dispatchTool?: ToolRuntimeContext['agentDispatchTool'];
} {
  const hostTools = context.agentHostTools?.filter((tool) => tool.name !== 'work_together');
  const parentDispatch = context.agentDispatchTool;
  const dispatchTool = parentDispatch
    ? (name: string, toolArgs: Record<string, unknown>) =>
        name === 'work_together'
          ? dispatchWorkTogether(toolArgs, { ...context, agentDepth: depth + 1 })
          : parentDispatch(name, toolArgs)
    : undefined;
  return {
    ...(hostTools ? { hostTools } : {}),
    ...(dispatchTool ? { dispatchTool } : {}),
  };
}

export async function dispatchWorkTogether(args: Record<string, unknown>, context: ToolRuntimeContext) {
  const document = typeof args.document === 'string' ? args.document : '';
  if (!document.trim()) return { ok: false, error: 'work_together: document is required' };
  const envDepth = process.env.ELANOUS_SUBAGENT_DEPTH;
  const rawDepth = context.agentDepth !== undefined
    ? context.agentDepth
    : envDepth === undefined
      ? 0
      : envDepth.trim() === ''
        ? Number.NaN
        : Number(envDepth);
  if (!Number.isSafeInteger(rawDepth) || rawDepth < 0)
    return { ok: false, error: 'work_together refused before launch: invalid nesting depth' };
  const depth = rawDepth;
  if (depth >= 1) return { ok: false, error: `work_together refused before launch: depth ${depth} reaches nesting.max_depth 1` };
  if (context.agentBudgetMinutes !== undefined && (!Number.isFinite(context.agentBudgetMinutes) || context.agentBudgetMinutes < 1))
    return { ok: false, error: 'work_together refused before launch: invalid parent budget' };
  let requested: number | undefined;
  if (args.budget_minutes !== undefined) {
    if (typeof args.budget_minutes !== 'number' || !Number.isFinite(args.budget_minutes) || Math.floor(args.budget_minutes) < 1)
      return { ok: false, error: 'work_together refused before launch: budget_minutes must be at least 1' };
    requested = Math.floor(args.budget_minutes);
  }
  if (requested !== undefined && context.agentBudgetMinutes !== undefined && requested > context.agentBudgetMinutes)
    return { ok: false, error: `work_together refused before launch: budget ${requested}m exceeds parent budget ${context.agentBudgetMinutes}m` };
  const childTools = buildWorkTogetherChildTools(context, depth);
  try {
    const result = await runUnionDocument(document, {
      now: Date.now, record() {}, signal: context.signal,
      async launch(request, signal) {
        const out = await dispatchAgent({ description: request.task.description, prompt: request.task.prompt, run_in_background: false,
          ...(requested !== undefined ? { budget_minutes: requested } : {}) }, {
          awaitResult: true, signal, parentSessionId: context.parentSessionId,
          ...(context.agentTaskId ? { parentTaskId: context.agentTaskId } : {}),
          ...childTools,
          cwd: context.agentCwd,
        });
        return { ok: true, output: out.output };
      },
    });
    return { ok: result.record.endReason === 'done', plan: result.plan, record: result.record };
  } catch (error) { return { ok: false, error: `work_together: ${error instanceof Error ? error.message : String(error)}` }; }
}
