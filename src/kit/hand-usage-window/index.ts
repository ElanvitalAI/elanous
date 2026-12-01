// HAND-USAGE-WINDOW (내부 문서 `HAND-CONTRACT` §5 · §13) — per-hand-instance
// usage window ledger, earliest-reset dispatch selection, and automatic usage_limit recovery.
// Owned by GUARDIAN (no new supervisor); zero provider-name branching.
//
// Invariants:
//   1. Usage windows (five_hour · weekly · utilization · resetAt · overage) are updated
//      exclusively from structured hand signals (usage.updated · turn.terminal/usage_limit).
//   2. Any instance with an active exhausted window or overage=true receives 0 new allocations.
//   3. Eligible instances are ordered by soonest upcoming resetAt first (when policy enables it).
//   4. A failed/usage_limit turn with resetAt within maxResumeWaitHours queues 1 resume candidate
//      at resetAt; if resetAt exceeds maxResumeWaitHours, it returns action='reassign' (0 resumes).
//   5. Before emitting a resume candidate at resetAt, if another instance already claimed (or
//      completed) the same workId, resume count is 0 (marked superseded, 0 duplicates).
import {
  handUsageWindowPolicyPath,
  loadHandUsageWindowPolicy,
  parseHandUsageWindowPolicy,
  type HandUsageWindowPolicy,
  type UsageWindowName,
} from './policy.js';

export {
  handUsageWindowPolicyPath,
  loadHandUsageWindowPolicy,
  parseHandUsageWindowPolicy,
  type HandUsageWindowPolicy,
  type UsageWindowName,
};

export interface WindowReading {
  /** Utilization fraction in [0, 1+]. */
  readonly utilization: number;
  /** Structured ISO-8601 reset timestamp. */
  readonly resetAt: string;
  /** Explicit exhaustion flag from structured CLI event (e.g. rejected / usage_limit). */
  readonly exhausted?: boolean;
}

export interface HandInstanceUsageRow {
  readonly instanceId: string;
  readonly updatedAt: string;
  readonly overage: boolean;
  readonly windows: Partial<Record<UsageWindowName, WindowReading>>;
  /** Explicit cooldown set by a structured failed/usage_limit terminal event. */
  readonly usageLimitResetAt?: string;
}

export type ResumeEntryStatus = 'pending' | 'dispatched' | 'superseded' | 'completed' | 'reassigned';

export interface UsageLimitResumeEntry {
  readonly workId: string;
  readonly instanceId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly failedAt: string;
  readonly resetAt: string;
  readonly status: ResumeEntryStatus;
  readonly settledBy?: string;
  readonly settledAt?: string;
}

export interface HandUsageWindowLedger {
  readonly instances: Readonly<Record<string, HandInstanceUsageRow>>;
  readonly resumes: readonly UsageLimitResumeEntry[];
  /** Current known owner instance per workId (from work claims). */
  readonly workOwners: Readonly<Record<string, string>>;
  /** Completed/closed workIds that must never be resumed. */
  readonly completedWorks: readonly string[];
}

export type HandUsageLedgerEvent =
  | {
      readonly kind: 'usage.signal';
      readonly at: string;
      readonly instanceId: string;
      readonly overage?: boolean;
      readonly windows?: Partial<Record<UsageWindowName, WindowReading>>;
    }
  | {
      readonly kind: 'turn.usage_limit';
      readonly at: string;
      readonly instanceId: string;
      readonly workId: string;
      readonly sessionId: string;
      readonly turnId: string;
      readonly resetAt: string;
      readonly window?: UsageWindowName;
    }
  | {
      readonly kind: 'work.claimed';
      readonly at: string;
      readonly workId: string;
      readonly instanceId: string;
    }
  | {
      readonly kind: 'work.completed';
      readonly at: string;
      readonly workId: string;
      readonly instanceId?: string;
    };

export interface DispatchCandidate {
  readonly instanceId: string;
  readonly nextResetAt: string | null;
}

export interface DispatchSelection {
  readonly eligible: readonly DispatchCandidate[];
  readonly skipped: ReadonlyArray<{ readonly instanceId: string; readonly reason: 'overage' | 'exhausted' }>;
}

export interface UsageLimitFailureResult {
  readonly ledger: HandUsageWindowLedger;
  readonly action: 'queued-resume' | 'reassign';
  readonly reason: string;
  readonly entry: UsageLimitResumeEntry;
}

export interface ResumeCandidate {
  readonly workId: string;
  readonly instanceId: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly resetAt: string;
  readonly reason: 'window-reset';
}

export interface ResumePlanResult {
  readonly ledger: HandUsageWindowLedger;
  readonly candidates: readonly ResumeCandidate[];
  readonly skipped: ReadonlyArray<{
    readonly workId: string;
    readonly instanceId: string;
    readonly reason: 'waiting-reset' | 'claimed-by-other-instance' | 'work-completed' | 'instance-still-blocked';
  }>;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const MS_PER_HOUR = 3_600_000; // not-policy: milliseconds per hour (clock conversion unit)

function parseIsoMs(value: unknown, field: string): number {
  if (typeof value !== 'string' || !ISO_RE.test(value)) {
    throw new Error(`${field}: required valid ISO-8601 timestamp`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new Error(`${field}: unparseable ISO-8601 timestamp`);
  }
  return ms;
}

export function createHandUsageWindowLedger(): HandUsageWindowLedger {
  return {
    instances: {},
    resumes: [],
    workOwners: {},
    completedWorks: [],
  };
}

function windowExhaustedAt(reading: WindowReading | undefined, nowMs: number, policy: HandUsageWindowPolicy): boolean {
  if (!reading) return false;
  const resetMs = Date.parse(reading.resetAt);
  if (!Number.isFinite(resetMs) || resetMs <= nowMs) return false;
  return reading.exhausted === true || reading.utilization >= policy.exhaustedUtilization;
}

/** Check whether a hand instance is currently blocked from receiving new allocations. */
export function instanceBlockReason(
  row: HandInstanceUsageRow | undefined,
  nowMs: number,
  policy: HandUsageWindowPolicy,
): 'overage' | 'exhausted' | null {
  if (!row) return null;
  if (policy.neverOverage && row.overage) return 'overage';
  if (row.usageLimitResetAt) {
    const limitMs = Date.parse(row.usageLimitResetAt);
    if (Number.isFinite(limitMs) && limitMs > nowMs) return 'exhausted';
  }
  for (const name of policy.windows) {
    if (windowExhaustedAt(row.windows[name], nowMs, policy)) return 'exhausted';
  }
  return null;
}

/** Earliest future resetAt timestamp across an instance's structured windows (null if none). */
export function soonestFutureResetAt(row: HandInstanceUsageRow | undefined, nowMs: number, policy: HandUsageWindowPolicy): string | null {
  if (!row) return null;
  let bestMs = Number.POSITIVE_INFINITY;
  let bestIso: string | null = null;
  for (const name of policy.windows) {
    const w = row.windows[name];
    if (!w) continue;
    const ms = Date.parse(w.resetAt);
    if (Number.isFinite(ms) && ms > nowMs && ms < bestMs) {
      bestMs = ms;
      bestIso = w.resetAt;
    }
  }
  return bestIso;
}

/** Record a structured usage.updated signal for one hand instance (never parsed from raw screen text). */
export function recordUsageSignal(
  ledger: HandUsageWindowLedger,
  signal: {
    readonly at: string;
    readonly instanceId: string;
    readonly overage?: boolean;
    readonly windows?: Partial<Record<UsageWindowName, WindowReading>>;
  },
): HandUsageWindowLedger {
  parseIsoMs(signal.at, 'signal.at');
  if (!signal.instanceId.trim()) throw new Error('signal.instanceId: required');
  const prev = ledger.instances[signal.instanceId];
  const mergedWindows: Partial<Record<UsageWindowName, WindowReading>> = { ...(prev?.windows ?? {}) };
  if (signal.windows) {
    for (const [k, reading] of Object.entries(signal.windows)) {
      if (!reading) continue;
      parseIsoMs(reading.resetAt, `windows.${k}.resetAt`);
      if (typeof reading.utilization !== 'number' || !Number.isFinite(reading.utilization) || reading.utilization < 0) {
        throw new Error(`windows.${k}.utilization: must be non-negative finite number`);
      }
      mergedWindows[k as UsageWindowName] = reading;
    }
  }
  const nextRow: HandInstanceUsageRow = {
    instanceId: signal.instanceId,
    updatedAt: signal.at,
    overage: signal.overage ?? prev?.overage ?? false,
    windows: mergedWindows,
    ...(prev?.usageLimitResetAt ? { usageLimitResetAt: prev.usageLimitResetAt } : {}),
  };
  return {
    ...ledger,
    instances: { ...ledger.instances, [signal.instanceId]: nextRow },
  };
}

/** Record a structured turn.terminal(failed · usage_limit) event and decide resume vs reassign. */
export function recordUsageLimitFailure(
  ledger: HandUsageWindowLedger,
  input: {
    readonly at: string;
    readonly instanceId: string;
    readonly workId: string;
    readonly sessionId: string;
    readonly turnId: string;
    readonly resetAt: string;
    readonly window?: UsageWindowName;
  },
  policy: HandUsageWindowPolicy,
): UsageLimitFailureResult {
  const nowMs = parseIsoMs(input.at, 'usage_limit.at');
  const resetMs = parseIsoMs(input.resetAt, 'usage_limit.resetAt');
  if (!input.instanceId.trim()) throw new Error('usage_limit.instanceId: required');
  if (!input.workId.trim()) throw new Error('usage_limit.workId: required');

  const prev = ledger.instances[input.instanceId];
  const prevLimitMs = prev?.usageLimitResetAt ? Date.parse(prev.usageLimitResetAt) : Number.NEGATIVE_INFINITY;
  const effectiveResetAt = Number.isFinite(prevLimitMs) && prevLimitMs > resetMs ? prev!.usageLimitResetAt! : input.resetAt;

  const updatedWindows: Partial<Record<UsageWindowName, WindowReading>> = { ...(prev?.windows ?? {}) };
  if (input.window) {
    updatedWindows[input.window] = {
      utilization: Math.max(prev?.windows[input.window]?.utilization ?? 0, policy.exhaustedUtilization),
      resetAt: input.resetAt,
      exhausted: true,
    };
  }

  const nextRow: HandInstanceUsageRow = {
    instanceId: input.instanceId,
    updatedAt: input.at,
    overage: prev?.overage ?? false,
    windows: updatedWindows,
    usageLimitResetAt: effectiveResetAt,
  };

  const waitMs = resetMs - nowMs;
  const maxWaitMs = policy.maxResumeWaitHours * MS_PER_HOUR;
  const tooLong = waitMs > maxWaitMs;
  const action: 'queued-resume' | 'reassign' = tooLong ? 'reassign' : 'queued-resume';
  const entry: UsageLimitResumeEntry = {
    workId: input.workId,
    instanceId: input.instanceId,
    sessionId: input.sessionId,
    turnId: input.turnId,
    failedAt: input.at,
    resetAt: input.resetAt,
    status: tooLong ? 'reassigned' : 'pending',
    ...(tooLong ? { settledAt: input.at } : {}),
  };

  // Replace any prior pending entry for the exact same (workId, instanceId) to prevent duplicates.
  const kept = ledger.resumes.filter(
    (r) => !(r.workId === input.workId && r.instanceId === input.instanceId && r.status === 'pending'),
  );

  return {
    ledger: {
      ...ledger,
      instances: { ...ledger.instances, [input.instanceId]: nextRow },
      resumes: [...kept, entry],
    },
    action,
    reason: tooLong
      ? `resetAt exceeds ${policy.maxResumeWaitHours}h horizon — reassign instead of waiting`
      : 'queued for auto-resume at resetAt',
    entry,
  };
}

/** Record that a workId has been claimed by an instance (supersedes any other instance's pending resume). */
export function markWorkClaimed(
  ledger: HandUsageWindowLedger,
  input: { readonly at: string; readonly workId: string; readonly instanceId: string },
): HandUsageWindowLedger {
  parseIsoMs(input.at, 'work.claimed.at');
  const nextResumes = ledger.resumes.map((entry) => {
    if (entry.workId === input.workId && entry.status === 'pending' && entry.instanceId !== input.instanceId) {
      return {
        ...entry,
        status: 'superseded' as const,
        settledBy: input.instanceId,
        settledAt: input.at,
      };
    }
    return entry;
  });
  return {
    ...ledger,
    resumes: nextResumes,
    workOwners: { ...ledger.workOwners, [input.workId]: input.instanceId },
  };
}

/** Record that a workId is completed/closed (cancels any pending resume for that workId). */
export function markWorkCompleted(
  ledger: HandUsageWindowLedger,
  input: { readonly at: string; readonly workId: string; readonly instanceId?: string },
): HandUsageWindowLedger {
  parseIsoMs(input.at, 'work.completed.at');
  const nextResumes = ledger.resumes.map((entry) => {
    if (entry.workId === input.workId && entry.status === 'pending') {
      return {
        ...entry,
        status: 'completed' as const,
        ...(input.instanceId ? { settledBy: input.instanceId } : {}),
        settledAt: input.at,
      };
    }
    return entry;
  });
  const completedWorks = ledger.completedWorks.includes(input.workId)
    ? ledger.completedWorks
    : [...ledger.completedWorks, input.workId];
  return {
    ...ledger,
    resumes: nextResumes,
    completedWorks,
  };
}

/** Filter out exhausted/overage instances (allocation=0) and order eligible instances by soonest resetAt first. */
export function selectDispatchableInstances(
  ledger: HandUsageWindowLedger,
  candidateInstanceIds: readonly string[],
  nowIso: string,
  policy: HandUsageWindowPolicy,
): DispatchSelection {
  const nowMs = parseIsoMs(nowIso, 'nowIso');
  const eligible: Array<{ instanceId: string; nextResetAt: string | null; resetMs: number }> = [];
  const skipped: Array<{ instanceId: string; reason: 'overage' | 'exhausted' }> = [];

  for (const instanceId of candidateInstanceIds) {
    const row = ledger.instances[instanceId];
    const reason = instanceBlockReason(row, nowMs, policy);
    if (reason) {
      skipped.push({ instanceId, reason });
      continue;
    }
    const nextResetAt = soonestFutureResetAt(row, nowMs, policy);
    const resetMs = nextResetAt ? Date.parse(nextResetAt) : Number.POSITIVE_INFINITY;
    eligible.push({ instanceId, nextResetAt, resetMs });
  }

  if (policy.preferEarliestReset) {
    eligible.sort((a, b) => {
      if (a.resetMs !== b.resetMs) return a.resetMs - b.resetMs;
      return a.instanceId.localeCompare(b.instanceId);
    });
  }

  return {
    eligible: eligible.map(({ instanceId, nextResetAt }) => ({ instanceId, nextResetAt })),
    skipped,
  };
}

/** Evaluate pending usage_limit turns at `nowIso` and return ready auto-resume candidates (0 duplicates). */
export function planUsageLimitResumes(
  ledger: HandUsageWindowLedger,
  options: {
    readonly nowIso: string;
    /** Optional live external claim map (workId -> owning instanceId) to guard against races. */
    readonly activeClaims?: Readonly<Record<string, string>>;
    readonly completedWorkIds?: readonly string[];
  },
  policy: HandUsageWindowPolicy,
): ResumePlanResult {
  const nowMs = parseIsoMs(options.nowIso, 'nowIso');
  const completedSet = new Set<string>([...ledger.completedWorks, ...(options.completedWorkIds ?? [])]);
  const candidates: ResumeCandidate[] = [];
  const skipped: Array<{
    workId: string;
    instanceId: string;
    reason: 'waiting-reset' | 'claimed-by-other-instance' | 'work-completed' | 'instance-still-blocked';
  }> = [];

  const nextResumes: UsageLimitResumeEntry[] = [];
  const dispatchedWorks = new Set<string>();

  for (const entry of ledger.resumes) {
    if (entry.status !== 'pending') {
      nextResumes.push(entry);
      continue;
    }
    if (completedSet.has(entry.workId)) {
      nextResumes.push({ ...entry, status: 'completed', settledAt: options.nowIso });
      skipped.push({ workId: entry.workId, instanceId: entry.instanceId, reason: 'work-completed' });
      continue;
    }
    const liveOwner = options.activeClaims?.[entry.workId] ?? ledger.workOwners[entry.workId];
    if (liveOwner && liveOwner !== entry.instanceId) {
      nextResumes.push({
        ...entry,
        status: 'superseded',
        settledBy: liveOwner,
        settledAt: options.nowIso,
      });
      skipped.push({ workId: entry.workId, instanceId: entry.instanceId, reason: 'claimed-by-other-instance' });
      continue;
    }
    const resetMs = Date.parse(entry.resetAt);
    if (nowMs < resetMs) {
      nextResumes.push(entry);
      skipped.push({ workId: entry.workId, instanceId: entry.instanceId, reason: 'waiting-reset' });
      continue;
    }
    const block = instanceBlockReason(ledger.instances[entry.instanceId], nowMs, policy);
    if (block) {
      nextResumes.push(entry);
      skipped.push({ workId: entry.workId, instanceId: entry.instanceId, reason: 'instance-still-blocked' });
      continue;
    }
    if (dispatchedWorks.has(entry.workId)) {
      nextResumes.push({ ...entry, status: 'superseded', settledAt: options.nowIso });
      skipped.push({ workId: entry.workId, instanceId: entry.instanceId, reason: 'claimed-by-other-instance' });
      continue;
    }
    dispatchedWorks.add(entry.workId);
    nextResumes.push({ ...entry, status: 'dispatched', settledAt: options.nowIso });
    candidates.push({
      workId: entry.workId,
      instanceId: entry.instanceId,
      sessionId: entry.sessionId,
      turnId: entry.turnId,
      resetAt: entry.resetAt,
      reason: 'window-reset',
    });
  }

  return {
    ledger: { ...ledger, resumes: nextResumes },
    candidates,
    skipped,
  };
}

/** Pure event-sourced fold so world-ledger replay reproduces identical instance/resume state. */
export function foldHandUsageWindowLedger(
  events: readonly HandUsageLedgerEvent[],
  policy: HandUsageWindowPolicy,
): HandUsageWindowLedger {
  let ledger = createHandUsageWindowLedger();
  for (const event of events) {
    switch (event.kind) {
      case 'usage.signal':
        ledger = recordUsageSignal(ledger, event);
        break;
      case 'turn.usage_limit':
        ledger = recordUsageLimitFailure(ledger, event, policy).ledger;
        break;
      case 'work.claimed':
        ledger = markWorkClaimed(ledger, event);
        break;
      case 'work.completed':
        ledger = markWorkCompleted(ledger, event);
        break;
    }
  }
  return ledger;
}

/** Deterministic Guardian observation lines (one line per hand instance). */
export function handUsageWindowSummaryLines(
  ledger: HandUsageWindowLedger,
  nowIso: string,
  policy: HandUsageWindowPolicy,
): string[] {
  const nowMs = parseIsoMs(nowIso, 'nowIso');
  return Object.values(ledger.instances)
    .sort((a, b) => a.instanceId.localeCompare(b.instanceId))
    .map((row) => {
      const blocked = instanceBlockReason(row, nowMs, policy);
      const pending = ledger.resumes.filter((r) => r.instanceId === row.instanceId && r.status === 'pending').length;
      const nextReset = soonestFutureResetAt(row, nowMs, policy) ?? row.usageLimitResetAt ?? 'none';
      return `${row.instanceId} · state=${blocked ?? 'ready'} · overage=${row.overage} · nextReset=${nextReset} · pendingResumes=${pending}`;
    });
}
