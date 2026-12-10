/**
 * Readback incident fold (`READBACK-BUSY-HAND-FALSE-INCIDENT-2`):
 *   Repeated or concurrent readback watches/failures targeting the same `(action, target)`
 *   collapse onto a single canonical incident key in `kit/incident`, so N concurrent or
 *   sequential failures produce exactly 1 open incident row instead of N alerts/escalations.
 */
import { raise, readIncidents, type IncidentIo, type RaiseResult } from '../../kit/incident/index.js';

export interface ReadbackFailureEvent {
  readonly action: string;
  readonly target: string;
  readonly owner: string;
  readonly by: string;
  readonly detail: string;
  readonly severity?: string;
  readonly unmeasured?: boolean;
  readonly ref?: string;
}

export interface FoldBatchResult {
  readonly results: readonly RaiseResult[];
  readonly openedCount: number;
  readonly mergedCount: number;
  readonly incidentsCreated: number;
  readonly uniqueKeys: readonly string[];
}

export function foldedReadbackIncidentKey(input: Pick<ReadbackFailureEvent, 'action' | 'target' | 'unmeasured'>): string {
  const prefix = input.unmeasured ? 'unmeasured' : 'readback';
  return `${prefix}:${input.action.trim()}:${input.target.trim().toUpperCase()}`;
}

export function raiseFoldedReadbackIncident(io: IncidentIo, failure: ReadbackFailureEvent, now: Date): RaiseResult {
  const key = foldedReadbackIncidentKey(failure);
  return raise(
    io,
    {
      key,
      owner: failure.owner,
      by: failure.by,
      detail: failure.detail,
      ...(failure.severity ? { severity: failure.severity } : {}),
      ...(failure.ref ? { refs: [failure.ref] } : {}),
    },
    now,
  );
}

/**
 * Process a batch of readback failure watches (including concurrent Promise launches) against `io`.
 * Same `(action, target)` watches fold into 1 incident via `kit/incident` locking + canonical key merge.
 */
export async function recordReadbackFailuresConcurrent(
  io: IncidentIo,
  failures: readonly ReadbackFailureEvent[],
  now: Date,
): Promise<FoldBatchResult> {
  const results = await Promise.all(
    failures.map((f) => Promise.resolve().then(() => raiseFoldedReadbackIncident(io, f, now))),
  );
  const openedCount = results.filter((r) => r.outcome === 'opened').length;
  const mergedCount = results.filter((r) => r.outcome === 'merged').length;
  const uniqueKeys = [...new Set(results.map((r) => r.incident?.key).filter((k): k is string => Boolean(k)))];
  const openCount = readIncidents(io).filter((inc) => uniqueKeys.includes(inc.key)).length;
  return {
    results,
    openedCount,
    mergedCount,
    incidentsCreated: openCount,
    uniqueKeys,
  };
}
