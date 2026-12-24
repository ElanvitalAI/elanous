// VERB-EXECUTE-OPS-HANDLER (0.4.12 P1): production `handler:ta-execute` for graphs/units/verbs/execute.yaml.
// Enforces pre-effect guardrails:
//   0. Only a run of our own graphs gets past the door (`ourRun`, set by the runner; shipped-graph.ts).
//   1. Non-empty action (context.action or ask) is required.
//   2. Explicit non-empty compensation/rollback plan (`context.undo`) is required BEFORE any effect.
//   3. Operations marked `requiresApproval: true` without `approvedBy` pause on `needs-human` before executing.
//   4. Executes only through catalogued or explicitly injected executors (or explicit dryRun planning) — never raw shell.
import { liveExecutors } from './ta-live-executors.js';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerResult } from './in-process-registry.js';

export interface ExecuteActionRequest {
  readonly stateRoot?: string;
  readonly beforeEffect?: InProcessHandlerContext['beforeEffect'];
  readonly action: string;
  readonly ask: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly undo: unknown;
  readonly prior: unknown;
  readonly approvedBy?: string;
  readonly graphId: string;
  readonly runId: string;
  readonly nodeId: string;
}

export interface ExecuteActionOutcome {
  readonly ok: boolean;
  readonly outcome?: 'done' | 'rework' | 'needs-human' | 'failed';
  readonly result: unknown;
  readonly evidence?: Readonly<Record<string, unknown>>;
  readonly undo?: unknown;
  readonly error?: string;
}

export type OperationalExecutor = (req: ExecuteActionRequest) => ExecuteActionOutcome | Promise<ExecuteActionOutcome>;

export interface TaExecuteHandlerDeps {
  readonly executors?: Readonly<Record<string, OperationalExecutor>>;
  readonly now?: () => string;
}

function hasCompensationPlan(undo: unknown): boolean {
  if (typeof undo === 'string') return undo.trim().length > 0;
  if (undo && typeof undo === 'object' && !Array.isArray(undo)) {
    return Object.keys(undo as Record<string, unknown>).length > 0;
  }
  return false;
}

/**
 * Create a production `handler:ta-execute` for `graphs/units/verbs/execute.yaml`.
 * Guarantees every completed effect carries a non-empty `undo` compensation plan and refuses
 * unapproved or unbacked operational actions fail-closed.
 */
export function createTaExecuteHandler(deps: TaExecuteHandlerDeps = {}): InProcessHandler {
  const clock = deps.now ?? (() => new Date().toISOString());

  return async (context: InProcessHandlerContext): Promise<InProcessHandlerResult> => {
    const executedAt = clock();
    const envelope = context.input && typeof context.input === 'object' && !Array.isArray(context.input)
      ? (context.input as Record<string, unknown>)
      : {};
    const ctx = envelope.context && typeof envelope.context === 'object' && !Array.isArray(envelope.context)
      ? (envelope.context as Record<string, unknown>)
      : {};
    const ask = typeof envelope.ask === 'string' ? envelope.ask.trim() : '';
    const action = typeof ctx.action === 'string' && ctx.action.trim() ? ctx.action.trim() : ask;
    const undo = ctx.undo;
    const dryRun = ctx.dryRun === true;
    const requiresApproval = ctx.requiresApproval === true;
    const approvedBy = typeof ctx.approvedBy === 'string' && ctx.approvedBy.trim() ? ctx.approvedBy.trim() : undefined;

    // The door, not the action: whatever is registered later is closed to other graphs as well. The approval of a person does not open it.
    if (context.ourRun !== true) {
      const reason = 'ta-execute runs its actions only for graphs that come with Elanous: this graph, or one that called it, is a plugin\'s, a member\'s or a changed copy';
      return {
        ok: false,
        outcome: 'failed',
        error: reason,
        result: { executed: false, action },
        evidence: { handler: 'ta-execute', action, executedAt, reason },
        undo: 'none',
      };
    }

    if (!action) {
      return {
        ok: false,
        outcome: 'failed',
        error: 'ta-execute requires a non-empty action (context.action or ask)',
        result: { executed: false },
        evidence: { handler: 'ta-execute', executedAt, error: 'missing-action' },
        undo: 'none',
      };
    }

    if (!hasCompensationPlan(undo)) {
      return {
        ok: false,
        outcome: 'failed',
        error: 'ta-execute requires a non-empty compensation plan (context.undo) before executing',
        result: { executed: false, action },
        evidence: { handler: 'ta-execute', action, executedAt, error: 'missing-undo-plan' },
        undo: 'missing',
      };
    }

    if (requiresApproval && !approvedBy) {
      return {
        ok: true,
        outcome: 'needs-human',
        result: { executed: false, action, reason: 'approval-required' },
        evidence: { handler: 'ta-execute', action, executedAt, approvalRequired: true },
        undo,
      };
    }

    const params = ctx.params && typeof ctx.params === 'object' && !Array.isArray(ctx.params)
      ? (ctx.params as Record<string, unknown>)
      : {};

    if (dryRun) {
      return {
        ok: true,
        outcome: 'done',
        result: { executed: false, dryRun: true, action, params },
        evidence: { handler: 'ta-execute', action, dryRun: true, executedAt, ...(approvedBy ? { approvedBy } : {}) },
        undo,
      };
    }

    const executor = deps.executors && Object.hasOwn(deps.executors, action) ? deps.executors[action] : undefined;
    if (typeof executor !== 'function') {
      return {
        ok: false,
        outcome: 'failed',
        error: `ta-execute has no registered operational executor for action: ${action}`,
        result: { executed: false, action },
        evidence: { handler: 'ta-execute', action, executedAt, error: 'unregistered-action' },
        undo,
      };
    }

    try {
      const res = await executor({
        stateRoot: context.stateRoot,
        beforeEffect: context.beforeEffect,
        action,
        ask,
        params,
        undo,
        prior: envelope.prior,
        ...(approvedBy ? { approvedBy } : {}),
        graphId: context.graphId,
        runId: context.runId,
        nodeId: context.nodeId,
      });
      const finalUndo = res.undo !== undefined ? res.undo : undo;
      if (!hasCompensationPlan(finalUndo)) {
        return {
          ok: false,
          outcome: 'failed',
          error: 'ta-execute executor returned empty compensation plan',
          result: res.result,
          evidence: { handler: 'ta-execute', action, executedAt, ...(res.evidence ?? {}), error: 'empty-undo' },
          undo: 'missing',
        };
      }
      return {
        ok: res.ok,
        outcome: res.outcome ?? (res.ok ? 'done' : 'failed'),
        result: res.result,
        evidence: {
          handler: 'ta-execute',
          action,
          executedAt,
          ...(approvedBy ? { approvedBy } : {}),
          ...(res.evidence ?? {}),
        },
        undo: finalUndo,
        ...(res.error ? { error: res.error } : {}),
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        outcome: 'failed',
        error,
        result: { executed: false, action },
        evidence: { handler: 'ta-execute', action, executedAt, error },
        undo,
      };
    }
  };
}

/** Default production `handler:ta-execute` registered in `in-process-registry.ts`. */
export const taExecuteHandler: InProcessHandler = createTaExecuteHandler({ executors: liveExecutors });
