import type { RunLedgerEntry, RunLedgerWriter } from './run-ledger.js';
import { appendRunStopEntryOnce, boundRunStopCause, isRunStopClass, recordRunStop, type RunStopClass, type RunStopInput } from './run-stop.js';

export type PodDiedCauseKind = 'signal' | 'rc' | 'limit' | 'unknown';
export type PodDiedLimitKind = 'memory' | 'time';

/** Structured termination cause for `pod-died` stops (signal, rc, or resource/time limit). */
export interface PodDiedCause {
  readonly kind: PodDiedCauseKind;
  readonly signal?: string;
  readonly rc?: number;
  readonly limit?: PodDiedLimitKind;
  readonly detail?: string;
}

export type PodDiedHandlingAction =
  | 'retry-higher-memory'
  | 'salvage-and-split'
  | 'retry-after-signal'
  | 'inspect-child-failure'
  | 'needs-owner';

export interface PodDiedHandling {
  readonly kind: PodDiedCauseKind;
  readonly action: PodDiedHandlingAction;
  readonly class: RunStopClass;
  readonly requeueWithoutAttempt: boolean;
  readonly nextMove: string;
}

export interface ImplementExitFacts {
  readonly exitCode?: number | null;
  readonly exitSignal?: string | null;
  readonly exitReason?: string;
}

const ptyExitSignals = new Map<string, string>();
const implementExitFactsByRunId = new Map<string, ImplementExitFacts>();

function trimTrackedExits<V>(map: Map<string, V>): void {
  while (map.size >= 512) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function recordPtyExitSignal(ptyId: string, signal: string | null | undefined): void {
  if (!ptyId || !signal) return;
  trimTrackedExits(ptyExitSignals);
  ptyExitSignals.set(ptyId, signal);
}

export function consumePtyExitSignal(ptyId: string): string | null {
  if (!ptyId) return null;
  const sig = ptyExitSignals.get(ptyId) ?? null;
  ptyExitSignals.delete(ptyId);
  return sig;
}

export function recordImplementExitFacts(runId: string, facts: ImplementExitFacts): void {
  if (!runId) return;
  trimTrackedExits(implementExitFactsByRunId);
  implementExitFactsByRunId.set(runId, facts);
}

export function consumeImplementExitFacts(runId: string): ImplementExitFacts | undefined {
  if (!runId) return undefined;
  const facts = implementExitFactsByRunId.get(runId);
  implementExitFactsByRunId.delete(runId);
  return facts;
}

export function formatImplementExitTag(facts: ImplementExitFacts & { readonly reached?: boolean }): string {
  const parts = [
    ...(facts.exitSignal ? [`signal=${facts.exitSignal}`] : []),
    ...(facts.exitCode !== undefined && facts.exitCode !== null && facts.exitCode !== 0 ? [`rc=${facts.exitCode}`] : []),
    ...(facts.exitReason && !facts.reached ? [`exitReason=${facts.exitReason}`] : []),
  ];
  return parts.length > 0 ? `종료 ${parts.join(' ')}` : '';
}

/** Map observed signal, exit code, and limit indicators into a structured `PodDiedCause`. */
export function classifyPodDiedCause(input: {
  signal?: string | null;
  rc?: number | null;
  oomKilled?: boolean;
  deadlineExceeded?: boolean;
  limit?: PodDiedLimitKind;
  detail?: string;
}): PodDiedCause {
  const signal = typeof input.signal === 'string' && input.signal.trim() ? input.signal.trim().toUpperCase() : undefined;
  const rc = typeof input.rc === 'number' && Number.isSafeInteger(input.rc) ? input.rc : undefined;
  const detail = typeof input.detail === 'string' && input.detail.trim() ? boundRunStopCause(input.detail) : undefined;
  if (input.oomKilled === true || input.limit === 'memory') {
    return { kind: 'limit', limit: 'memory', ...(signal ? { signal } : {}), ...(rc !== undefined ? { rc } : {}), ...(detail ? { detail } : {}) };
  }
  if (input.deadlineExceeded === true || input.limit === 'time') {
    return { kind: 'limit', limit: 'time', ...(signal ? { signal } : {}), ...(rc !== undefined ? { rc } : {}), ...(detail ? { detail } : {}) };
  }
  if (signal) {
    return { kind: 'signal', signal, ...(rc !== undefined ? { rc } : {}), ...(detail ? { detail } : {}) };
  }
  if (rc !== undefined) {
    return { kind: 'rc', rc, ...(detail ? { detail } : {}) };
  }
  return { kind: 'unknown', ...(detail ? { detail } : {}) };
}

const INTERRUPT_SIGNALS = new Set(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGHUP']);

/** Prescribe per-cause handling for a `pod-died` termination cause. */
export function handlePodDiedByCause(cause: PodDiedCause): PodDiedHandling {
  if (cause.kind === 'limit') {
    if (cause.limit === 'memory') {
      return {
        kind: 'limit',
        action: 'retry-higher-memory',
        class: 'pod-died',
        requeueWithoutAttempt: true,
        nextMove: 'Increase memory tier or reduce host concurrency and resume from salvage',
      };
    }
    return {
      kind: 'limit',
      action: 'salvage-and-split',
      class: 'pod-died',
      requeueWithoutAttempt: false,
      nextMove: 'Salvage branch commits or diff and split the goal before relaunch',
    };
  }
  if (cause.kind === 'signal') {
    const interrupt = cause.signal ? INTERRUPT_SIGNALS.has(cause.signal.toUpperCase()) : false;
    return {
      kind: 'signal',
      action: interrupt ? 'retry-after-signal' : 'inspect-child-failure',
      class: 'pod-died',
      requeueWithoutAttempt: interrupt,
      nextMove: interrupt
        ? `Child terminated by ${cause.signal ?? 'signal'}; salvage worktree and retry on a healthy host`
        : `Child crashed with ${cause.signal ?? 'signal'}; inspect crash log and child worktree before retry`,
    };
  }
  if (cause.kind === 'rc') {
    return {
      kind: 'rc',
      action: 'inspect-child-failure',
      class: 'pod-died',
      requeueWithoutAttempt: false,
      nextMove: `Child exited rc=${cause.rc ?? 'unknown'}; inspect child ledger and output before retry`,
    };
  }
  return {
    kind: 'unknown',
    action: 'needs-owner',
    class: 'pod-died',
    requeueWithoutAttempt: false,
    nextMove: 'Termination cause unobserved; inspect host process logs and child worktree',
  };
}

export function sanitizeTerminationCause(value: unknown): PodDiedCause | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row.kind !== 'signal' && row.kind !== 'rc' && row.kind !== 'limit' && row.kind !== 'unknown') return undefined;
  const signal = typeof row.signal === 'string' && row.signal.trim() ? row.signal.trim().toUpperCase() : undefined;
  const rc = typeof row.rc === 'number' && Number.isSafeInteger(row.rc) ? row.rc : undefined;
  const limit = row.limit === 'memory' || row.limit === 'time' ? row.limit : undefined;
  const detail = typeof row.detail === 'string' && row.detail.trim() ? boundRunStopCause(row.detail) : undefined;
  return {
    kind: row.kind,
    ...(signal ? { signal } : {}),
    ...(rc !== undefined ? { rc } : {}),
    ...(limit ? { limit } : {}),
    ...(detail ? { detail } : {}),
  };
}

/** Record one `event='stop'` entry with validated `terminationCause` attached alongside standard stop fields. */
export function recordPodDiedStop(
  input: RunStopInput & { terminationCause?: PodDiedCause },
  write: RunLedgerWriter = appendRunStopEntryOnce,
): RunLedgerEntry {
  const terminationCause = sanitizeTerminationCause(input.terminationCause);
  let writtenEntry: RunLedgerEntry | undefined;
  const returned = recordRunStop(
    { ...input, class: isRunStopClass(input.class) ? input.class : 'pod-died' },
    (entry) => {
      const enriched = terminationCause ? { ...entry, data: { ...entry.data, terminationCause } } : entry;
      const result: unknown = write(enriched);
      const isWrittenRow = typeof result === 'object' && result !== null
        && (result as RunLedgerEntry).runId === input.runId && (result as RunLedgerEntry).event === 'stop';
      writtenEntry = isWrittenRow ? result as RunLedgerEntry : enriched;
      return writtenEntry;
    },
  );
  return writtenEntry ?? returned;
}

/** Read structured `terminationCause` from a `stop` ledger entry, when present. */
export function readPodDiedCause(entry: RunLedgerEntry): PodDiedCause | undefined {
  if (entry.event !== 'stop') return undefined;
  return sanitizeTerminationCause(entry.data.terminationCause);
}
