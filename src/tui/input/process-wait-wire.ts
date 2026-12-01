/**
 * Structured runtime process-wait wire & correlation tracker (AUTO-CONTINUE-SKIP-PROCESS-WAIT).
 *
 * Contract:
 *  - Only an explicit, structured runtime wait state (`process_wait.enter` / `process_wait.exit`)
 *    correlated to `(sessionId, turnId, waitId)` with monotonic `seq` qualifies as a process wait.
 *  - Output prose (e.g. "Waiting for process <id>"), model-authored `planOutcome: waiting`,
 *    and merely active/running shell processes are NEVER treated as process-wait signals.
 *  - Unsupported providers omit `processWait` (returns `undefined`, preserving existing counters).
 *  - Exited (`completed | failed | cancelled | timeout`), mismatched `turnId`, stale/duplicate `seq`,
 *    or transport disconnect without reconciliation fail closed (`isTurnProcessWait === false`).
 */

export const PROCESS_WAIT_WIRE_SCHEMA = 'process-wait@1' as const;

export type ProcessWaitPhase = 'waiting' | 'exited';

export type ProcessWaitExitOutcome = 'completed' | 'failed' | 'cancelled' | 'timeout' | 'unknown';

export interface ProcessWaitTarget {
  readonly namespace: string;
  readonly id: string;
}

export interface ProcessWaitState {
  readonly schemaVersion: typeof PROCESS_WAIT_WIRE_SCHEMA;
  readonly provider: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly waitId: string;
  readonly target: ProcessWaitTarget;
  readonly phase: ProcessWaitPhase;
  readonly seq: number;
  readonly outcome?: ProcessWaitExitOutcome;
  readonly exitCode?: number;
}

export interface ProcessWaitEvent {
  readonly kind: 'process_wait.enter' | 'process_wait.exit';
  readonly schemaVersion: typeof PROCESS_WAIT_WIRE_SCHEMA;
  readonly provider: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly waitId: string;
  readonly target: ProcessWaitTarget;
  readonly seq: number;
  readonly outcome?: ProcessWaitExitOutcome;
  readonly exitCode?: number;
}

const VALID_PHASES: ReadonlySet<string> = new Set(['waiting', 'exited']);
const VALID_OUTCOMES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled', 'timeout', 'unknown']);

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function validSeq(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Host side: parse untrusted `processWait` payload crossing the child/adapter boundary. Fail-closed. */
export function parseProcessWaitWire(value: unknown): ProcessWaitState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.schemaVersion !== PROCESS_WAIT_WIRE_SCHEMA) return undefined;
  const provider = nonEmptyString(raw.provider);
  const sessionId = nonEmptyString(raw.sessionId);
  const turnId = nonEmptyString(raw.turnId);
  const waitId = nonEmptyString(raw.waitId);
  const seq = validSeq(raw.seq);
  if (!provider || !sessionId || !turnId || !waitId || seq === undefined) return undefined;
  if (typeof raw.phase !== 'string' || !VALID_PHASES.has(raw.phase)) return undefined;
  const targetRaw = raw.target;
  if (!targetRaw || typeof targetRaw !== 'object' || Array.isArray(targetRaw)) return undefined;
  const targetObj = targetRaw as Record<string, unknown>;
  const namespace = nonEmptyString(targetObj.namespace);
  const id = nonEmptyString(targetObj.id);
  if (!namespace || !id) return undefined;

  const phase = raw.phase as ProcessWaitPhase;
  let outcome: ProcessWaitExitOutcome | undefined;
  if (phase === 'exited') {
    if (typeof raw.outcome !== 'string' || !VALID_OUTCOMES.has(raw.outcome)) return undefined;
    outcome = raw.outcome as ProcessWaitExitOutcome;
  } else if (raw.outcome !== undefined) {
    return undefined;
  }

  let exitCode: number | undefined;
  if (raw.exitCode !== undefined) {
    if (typeof raw.exitCode !== 'number' || !Number.isSafeInteger(raw.exitCode)) return undefined;
    exitCode = raw.exitCode;
  }

  return {
    schemaVersion: PROCESS_WAIT_WIRE_SCHEMA,
    provider,
    sessionId,
    turnId,
    waitId,
    target: { namespace, id },
    phase,
    seq,
    ...(outcome !== undefined ? { outcome } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  };
}

/**
 * Pure structured predicate for auto-continue: returns true ONLY when the turn ended while
 * explicitly waiting on a correlated external runtime process (`phase === 'waiting'`).
 * Never inspects output text, prose, or model-authored plan fields.
 */
export function isTurnProcessWait(
  processWait: ProcessWaitState | undefined,
  turnId?: string,
): processWait is ProcessWaitState {
  if (!processWait) return false;
  if (processWait.schemaVersion !== PROCESS_WAIT_WIRE_SCHEMA) return false;
  if (processWait.phase !== 'waiting') return false;
  if (!processWait.waitId || !processWait.target.namespace || !processWait.target.id) return false;
  if (turnId !== undefined && processWait.turnId !== turnId) return false;
  return true;
}

export interface ProcessWaitTracker {
  /** Apply a structured runtime enter/exit event. Duplicate, out-of-order, or invalid events are ignored. */
  apply(event: ProcessWaitEvent): boolean;
  /** Invalidate all active waits on transport disconnect/reconnect without reconciliation. */
  invalidateTransport(sessionId?: string): void;
  /** Return the active correlated `ProcessWaitState` for `(sessionId, turnId)`, or `undefined` if none is waiting. */
  activeForTurn(sessionId: string, turnId: string): ProcessWaitState | undefined;
  /** Return the latest recorded state for a specific `(sessionId, turnId, waitId)` (for diagnostics/tests). */
  get(sessionId: string, turnId: string, waitId: string): ProcessWaitState | undefined;
}

/**
 * Stateful runtime correlation tracker for `process_wait.enter` / `process_wait.exit` events.
 * Handles monotonic `seq` ordering, duplicate suppression, multi-wait turns, and disconnect invalidation.
 */
export function createProcessWaitTracker(): ProcessWaitTracker {
  const byKey = new Map<string, ProcessWaitState>();
  const keyOf = (sessionId: string, turnId: string, waitId: string): string => `${sessionId}\0${turnId}\0${waitId}`;

  return {
    apply(event) {
      if (event.schemaVersion !== PROCESS_WAIT_WIRE_SCHEMA) return false;
      const provider = nonEmptyString(event.provider);
      const sessionId = nonEmptyString(event.sessionId);
      const turnId = nonEmptyString(event.turnId);
      const waitId = nonEmptyString(event.waitId);
      const seq = validSeq(event.seq);
      const namespace = nonEmptyString(event.target?.namespace);
      const id = nonEmptyString(event.target?.id);
      if (!provider || !sessionId || !turnId || !waitId || seq === undefined || !namespace || !id) return false;

      const key = keyOf(sessionId, turnId, waitId);
      const prev = byKey.get(key);
      // Duplicate or out-of-order stale event is ignored (fail-closed).
      if (prev && seq <= prev.seq) return false;

      if (event.kind === 'process_wait.enter') {
        // Cannot re-enter an already-exited waitId.
        if (prev && prev.phase === 'exited') return false;
        byKey.set(key, {
          schemaVersion: PROCESS_WAIT_WIRE_SCHEMA,
          provider,
          sessionId,
          turnId,
          waitId,
          target: { namespace, id },
          phase: 'waiting',
          seq,
        });
        return true;
      }

      if (event.kind === 'process_wait.exit') {
        const outcome: ProcessWaitExitOutcome = event.outcome && VALID_OUTCOMES.has(event.outcome) ? event.outcome : 'unknown';
        // Ignore orphan exit for an unknown waitId (no matching enter) or mismatched target.
        if (!prev || prev.target.namespace !== namespace || prev.target.id !== id) return false;
        byKey.set(key, {
          schemaVersion: PROCESS_WAIT_WIRE_SCHEMA,
          provider,
          sessionId,
          turnId,
          waitId,
          target: { namespace, id },
          phase: 'exited',
          seq,
          outcome,
          ...(event.exitCode !== undefined && Number.isSafeInteger(event.exitCode) ? { exitCode: event.exitCode } : {}),
        });
        return true;
      }

      return false;
    },

    invalidateTransport(sessionId) {
      for (const [key, entry] of byKey.entries()) {
        if (sessionId !== undefined && entry.sessionId !== sessionId) continue;
        if (entry.phase === 'waiting') {
          byKey.set(key, {
            ...entry,
            phase: 'exited',
            outcome: 'unknown',
          });
        }
      }
    },

    activeForTurn(sessionId, turnId) {
      let latest: ProcessWaitState | undefined;
      for (const entry of byKey.values()) {
        if (entry.sessionId !== sessionId || entry.turnId !== turnId) continue;
        if (entry.phase !== 'waiting') continue;
        if (!latest || entry.seq > latest.seq) latest = entry;
      }
      return latest;
    },

    get(sessionId, turnId, waitId) {
      return byKey.get(keyOf(sessionId, turnId, waitId));
    },
  };
}
