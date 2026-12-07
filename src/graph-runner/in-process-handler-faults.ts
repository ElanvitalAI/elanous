import type { InProcessHandlerResult } from './in-process-registry.js';

/**
 * SI-HANDLER-ERROR-CLASSIFY (G2): separates graph-engine faults (handler throw,
 * unregistered handler, max_visits / budget exhaustion, ledger write failure)
 * from normal task-level failures so pilot cutover gates count engine faults cleanly.
 */
export type HandlerErrorFaultClass = 'engine' | 'task';

export type EngineFaultCode =
  | 'handler-throw'
  | 'unregistered-handler'
  | 'max-visits-exceeded'
  | 'ledger-write-failed';

export type TaskFaultCode = 'handler-failed';

export type HandlerErrorCode = EngineFaultCode | TaskFaultCode;

export interface HandlerErrorClassification {
  readonly fault: HandlerErrorFaultClass;
  readonly code: HandlerErrorCode;
  readonly reason: string;
  readonly nodeId?: string;
  readonly handler?: string;
}

export class InProcessHandlerEngineError extends Error {
  readonly fault: 'engine' = 'engine';
  readonly code: EngineFaultCode;
  readonly nodeId?: string;
  readonly handler?: string;

  constructor(
    code: EngineFaultCode,
    message: string,
    meta?: { readonly nodeId?: string; readonly handler?: string; readonly cause?: unknown },
  ) {
    super(message, meta?.cause !== undefined ? { cause: meta.cause } : undefined);
    this.name = 'InProcessHandlerEngineError';
    this.code = code;
    this.nodeId = meta?.nodeId;
    this.handler = meta?.handler;
  }
}

const LEDGER_FS_ERRNOS = new Set(['EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'EIO', 'EBUSY', 'ENOENT']);

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isLedgerWriteError(error: unknown, message: string): boolean {
  if (/\b(?:graph run write lock|persistGraphRun|persistOwnedRun|graph loop budget ledger|graph extension ledger|ledger write|write\.lock)\b/i.test(message)) {
    return true;
  }
  const errno = error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined;
  if (typeof errno === 'string' && LEDGER_FS_ERRNOS.has(errno) && /(?:graph-runs|\.tmp\b|write\.lock|ledger)/i.test(message)) {
    return true;
  }
  return false;
}

export interface ClassifyInProcessHandlerErrorInput {
  readonly error?: unknown;
  readonly result?: InProcessHandlerResult;
  readonly graphStatus?: string;
  readonly nodeId?: string;
  readonly handler?: string;
}

/**
 * Classify a handler execution failure into `'engine'` (throw, unregistered handler,
 * max_visits exhaustion, ledger write failure) vs `'task'` (structured non-ok handler result).
 * Returns `undefined` when the handler succeeded (`result.ok === true`) with no engine error.
 */
export function classifyInProcessHandlerError(
  input: ClassifyInProcessHandlerErrorInput,
): HandlerErrorClassification | undefined {
  const baseMeta = {
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    ...(input.handler ? { handler: input.handler } : {}),
  };

  if (input.error instanceof InProcessHandlerEngineError) {
    return {
      fault: 'engine',
      code: input.error.code,
      reason: input.error.message,
      ...(input.error.nodeId ?? input.nodeId ? { nodeId: input.error.nodeId ?? input.nodeId } : {}),
      ...(input.error.handler ?? input.handler ? { handler: input.error.handler ?? input.handler } : {}),
    };
  }

  if (input.graphStatus === 'budget-exceeded') {
    return {
      fault: 'engine',
      code: 'max-visits-exceeded',
      reason: 'graph node exceeded max_visits or step budget',
      ...baseMeta,
    };
  }

  if (input.error !== undefined) {
    const message = errorMessage(input.error);
    if (/^(?:unknown in-process handler for |invalid in-process handler recipe:)/i.test(message)) {
      return { fault: 'engine', code: 'unregistered-handler', reason: message, ...baseMeta };
    }
    if (/\b(?:max_visits|maxVisits|budget-exceeded|visit limit reached)\b/i.test(message)) {
      return { fault: 'engine', code: 'max-visits-exceeded', reason: message, ...baseMeta };
    }
    if (isLedgerWriteError(input.error, message)) {
      return { fault: 'engine', code: 'ledger-write-failed', reason: message, ...baseMeta };
    }
    return { fault: 'engine', code: 'handler-throw', reason: message, ...baseMeta };
  }

  if (input.result !== undefined) {
    if (input.result.ok) return undefined;
    if (input.result.outcome === '__threw__') {
      const reason = input.result.error ?? 'in-process handler threw an uncaught error';
      return { fault: 'engine', code: 'handler-throw', reason, ...baseMeta };
    }
    return {
      fault: 'task',
      code: 'handler-failed',
      reason: input.result.error ?? `handler returned non-ok outcome: ${input.result.outcome}`,
      ...baseMeta,
    };
  }

  return undefined;
}

export function isEngineFault(classification: HandlerErrorClassification | undefined): boolean {
  return classification?.fault === 'engine';
}
