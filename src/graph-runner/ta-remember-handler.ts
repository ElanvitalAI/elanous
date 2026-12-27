// VERB-REMEMBER (0.4.12 P1): production `handler:ta-remember` backed by the 3-layer GRAPH-MEMORY-SCOPES port
// (instance · template · global). Works both directly with an injected GraphMemoryBinding and via runner.ts's
// `result.memory` -> `applyHandlerMemory(...)` hook when executed inside `runGraph` with `deps.memory`.
import {
  applyHandlerMemory,
  readNodeMemory,
  type GraphMemoryBinding,
  type HandlerMemoryRequest,
  type PortMemoryRow,
  type PortMemoryScope,
} from './graph-memory-port.js';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerResult } from './in-process-registry.js';
import { redactSecretText } from '../debug/secret-redaction.js';

export interface TaRememberHandlerDeps {
  readonly memory?: GraphMemoryBinding;
  readonly approverFor?: (entry: { approvalNode?: string; to: 'template' | 'global' }, sourceId: string) => string | undefined;
}

interface ParsedRememberIntent {
  readonly write: Array<{ key: string; text: string; ttlMs?: number }>;
  readonly promote: Array<{ key: string; to: 'template' | 'global'; approvalNode?: string }>;
  readonly recall: boolean;
}

const THREE_LAYERS: readonly PortMemoryScope[] = ['instance', 'template', 'global'];

function parseRememberIntent(input: unknown): { ok: true; intent: ParsedRememberIntent } | { ok: false; error: string } {
  const envelope = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
  const ctx = envelope.context && typeof envelope.context === 'object' && !Array.isArray(envelope.context)
    ? (envelope.context as Record<string, unknown>)
    : {};

  const write: Array<{ key: string; text: string; ttlMs?: number }> = [];
  if (ctx.write !== undefined) {
    if (!Array.isArray(ctx.write)) return { ok: false, error: 'context.write must be an array' };
    for (const raw of ctx.write) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: 'context.write entry must be an object' };
      }
      const row = raw as Record<string, unknown>;
      const key = typeof row.key === 'string' ? row.key.trim() : '';
      const text = typeof row.text === 'string' ? row.text.trim() : '';
      if (!key || !text) return { ok: false, error: 'context.write entry requires non-empty key and text' };
      if (row.ttlMs !== undefined && (typeof row.ttlMs !== 'number' || !Number.isFinite(row.ttlMs) || row.ttlMs <= 0)) {
        return { ok: false, error: 'context.write entry ttlMs must be a positive number' };
      }
      write.push({ key, text, ...(row.ttlMs === undefined ? {} : { ttlMs: row.ttlMs }) });
    }
  }

  const promote: Array<{ key: string; to: 'template' | 'global'; approvalNode?: string }> = [];
  if (ctx.promote !== undefined) {
    if (!Array.isArray(ctx.promote)) return { ok: false, error: 'context.promote must be an array' };
    for (const raw of ctx.promote) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, error: 'context.promote entry must be an object' };
      }
      const row = raw as Record<string, unknown>;
      const key = typeof row.key === 'string' ? row.key.trim() : '';
      const to = row.to;
      if (!key) return { ok: false, error: 'context.promote entry requires non-empty key' };
      if (to !== 'template' && to !== 'global') {
        return { ok: false, error: `context.promote target must be template or global (got "${String(to)}")` };
      }
      const approvalNode = typeof row.approvalNode === 'string' && row.approvalNode.trim() ? row.approvalNode.trim() : undefined;
      promote.push({ key, to, ...(approvalNode ? { approvalNode } : {}) });
    }
  }

  const recall = ctx.recall === true;

  // Fallback: if no explicit context.write/promote/recall was passed, treat non-empty `ask` as an instance write.
  if (write.length === 0 && promote.length === 0 && !recall) {
    const askText = typeof envelope.ask === 'string' ? envelope.ask.trim() : '';
    if (!askText) {
      return { ok: false, error: 'ta-remember requires non-empty ask or context.write / context.promote / context.recall' };
    }
    const key = typeof ctx.key === 'string' && ctx.key.trim() ? ctx.key.trim() : 'note';
    write.push({ key, text: askText });
  }

  return { ok: true, intent: { write, promote, recall } };
}

/**
 * Create a production `handler:ta-remember` bound optionally to a direct 3-layer GraphMemoryBinding.
 * When `deps.memory` is omitted, returns `result.memory` (`HandlerMemoryRequest`) so `runner.ts` applies
 * writes/promotions through the run's authenticated `deps.memory` binding (`GRAPH-MEMORY-SCOPES`).
 */
export function createTaRememberHandler(deps: TaRememberHandlerDeps = {}): InProcessHandler {
  return async (context: InProcessHandlerContext): Promise<InProcessHandlerResult> => {
    // A state root is not an identity. Refuse before parsing or producing a successful
    // memory request unless the host supplied a bound store or authenticated owner.
    if (!deps.memory && !context.memory && !context.verifiedOwnerId)
      return { ok: false, outcome: 'failed', error: 'Remember requires a verified member session and bound memory' };
    const envelope = context.input as { ask?: unknown; context?: Record<string, unknown> } | null;
    const ctx = envelope?.context;
    const key = typeof ctx?.key === 'string' ? ctx.key.trim() : '';
    const lesson = ctx?.proposeLesson === true;
    const promote = (context.nodeInput as { approveLesson?: boolean } | undefined)?.approveLesson === true;
    if ((lesson || promote) && (!context.memory || !key || key !== ctx?.key)) {
      return { ok: false, outcome: 'failed', error: 'Lesson requires bound memory and a valid key' };
    }
    const parsed = parseRememberIntent(promote
      ? { context: { promote: [{ key, to: 'template', approvalNode: 'approve-lesson' }] } }
      : lesson ? { context: { write: [{ key, text: envelope?.ask }], recall: true } } : context.input);
    if (!parsed.ok) {
      return {
        ok: false,
        outcome: 'failed',
        error: parsed.error,
        result: { written: [], promoted: [], layers: THREE_LAYERS },
        evidence: { handler: 'ta-remember', error: parsed.error },
      };
    }

    // Proposed lessons cross the instance boundary: never persist a known secret in the first place.
    if (lesson && parsed.intent.write.some(row => redactSecretText(row.text) !== row.text || redactSecretText(row.key) !== row.key)) {
      return { ok: false, outcome: 'failed', error: 'Lesson contains a secret' };
    }

    const request: HandlerMemoryRequest = {
      ...(parsed.intent.write.length ? { write: parsed.intent.write } : {}),
      ...(parsed.intent.promote.length ? { promote: parsed.intent.promote } : {}),
    };

    if (deps.memory) {
      try {
        const approverFor = deps.approverFor ?? (() => undefined);
        const written = (request.write?.length || request.promote?.length)
          ? await applyHandlerMemory(
              deps.memory,
              { graphId: context.graphId, runId: context.runId, nodeId: context.nodeId },
              request,
              approverFor,
            )
          : [];
        const recalled: readonly PortMemoryRow[] = await readNodeMemory(deps.memory, context.graphId, context.runId);
        return {
          ok: true,
          outcome: 'done',
          result: {
            written,
            promoted: parsed.intent.promote.map((p) => ({ key: p.key, to: p.to })),
            recalled,
            layers: THREE_LAYERS,
          },
          evidence: {
            handler: 'ta-remember',
            layers: THREE_LAYERS,
            storeIds: written.map((w) => w.id),
            writtenCount: written.length,
            promotedCount: parsed.intent.promote.length,
            recalledCount: recalled.length,
          },
        };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          outcome: 'failed',
          error,
          result: { written: [], promoted: [], layers: THREE_LAYERS },
          evidence: { handler: 'ta-remember', layers: THREE_LAYERS, error },
        };
      }
    }

    return {
      ok: true,
      outcome: lesson && !promote ? 'proposed' : 'done',
      ...(request.write?.length || request.promote?.length ? { memory: request } : {}),
      result: {
        keys: parsed.intent.write.map((w) => w.key),
        writeCount: parsed.intent.write.length,
        promoteCount: parsed.intent.promote.length,
        recall: parsed.intent.recall,
        ...(parsed.intent.recall && context.memory
          ? { recalled: context.memory.filter(row => !key || row.key === key) } : {}),
        layers: THREE_LAYERS,
      },
      evidence: {
        handler: 'ta-remember',
        layers: THREE_LAYERS,
        keys: parsed.intent.write.map((w) => w.key),
        promoteTargets: parsed.intent.promote.map((p) => `${p.key}:${p.to}`),
      },
    };
  };
}

/** Default production `handler:ta-remember` registered in `in-process-registry.ts`. */
export const taRememberHandler: InProcessHandler = createTaRememberHandler();
