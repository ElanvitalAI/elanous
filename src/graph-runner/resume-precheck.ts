// RUN-RESUME-PRECHECK (0.4.2 P1 · OP #251324 · prerequisite GRAPH-NODE-RESUME):
// Pre-resume recheck of the run's durable event ledger (run/event ID · emittedAt · sequence cursor),
// board/release edition drift, and prerequisite/approval/cancellation policy before resuming a checkpoint.
//
// Rules:
// - Never infer a missing/unreadable durable event ledger as pass.
// - Benign new evidence within allowed scope + satisfied prerequisite → allow existing checkpoint resume
//   and advance `resumePrecheckCursor`.
// - Cancellation, permission/approval revocation, destructive impact, external-publish impact,
//   board/edition drift, or unmet prerequisite → refuse before any node executes, recording exact
//   event ID, block kind, real owner, and resolution deadline in the run state.
import { existsSync } from 'node:fs';
import type { GraphEvent } from './graph-events.js';
import { graphRunEventLedgerPath, readGraphRunEvents } from './graph-run-event-ledger.js';
import type { GraphRunState } from './runner-types.js';

export type ResumePrecheckVerdict = 'allow' | 'blocked';

export type ResumePrecheckBlockKind =
  | 'ledger-missing'
  | 'ledger-corrupt'
  | 'ledger-sequence-gap'
  | 'cancelled'
  | 'permission-revoked'
  | 'destructive-impact'
  | 'external-publish-impact'
  | 'board-drift'
  | 'prerequisite-unmet';

export type ExternalBlockingKind =
  | 'cancelled'
  | 'permission-revoked'
  | 'destructive-impact'
  | 'external-publish-impact'
  | 'board-drift';

export interface ResumePrecheckBoardContext {
  /** Current board/release edition identifier (e.g. "0.4.2"). */
  readonly currentVersion?: string;
  /** Expected/pinned board/release edition identifier at run start. */
  readonly expectedVersion?: string;
  /** Current board/policy commit or revision SHA. */
  readonly currentCommit?: string;
  /** Expected/pinned commit or revision SHA at run start. */
  readonly expectedCommit?: string;
  /** Whether declared prerequisite (e.g. GRAPH-NODE-RESUME or upstream cell) is satisfied. */
  readonly prerequisiteSatisfied?: boolean;
  /** Identifier of the prerequisite being checked. */
  readonly prerequisiteId?: string;
  /** Real owner seat/actor responsible for resolving a precheck block. */
  readonly owner?: string;
  /** ISO timestamp deadline for resolving a precheck block. */
  readonly deadlineAt?: string;
}

export interface ResumePrecheckOptions {
  /** Require the durable run event ledger to exist and cover saved graphEventSequence. */
  readonly requireEventLedger?: boolean;
  /** Board/edition drift and prerequisite context to verify before resuming. */
  readonly board?: ResumePrecheckBoardContext;
  /** Explicit sequence cursor after which external events are inspected. */
  readonly afterSequence?: number;
  /** Default real owner recorded when a blocking event lacks its own owner field. */
  readonly defaultOwner?: string;
  /** Default ISO deadline recorded when a blocking event lacks its own deadlineAt field. */
  readonly defaultDeadlineAt?: string;
  /** Deterministic clock for simulation/tests. */
  readonly now?: () => Date;
}

export interface ResumeBlockedSummary {
  readonly at: string;
  readonly blockKind: ResumePrecheckBlockKind;
  readonly eventId?: string;
  readonly eventAt?: string;
  readonly sequence?: number;
  readonly owner: string;
  readonly deadlineAt: string;
  readonly reason: string;
}

export interface ResumePrecheckRecord {
  readonly checkedAt: string;
  readonly runId: string;
  readonly graphId: string;
  readonly ledgerPath: string;
  readonly ledgerPresent: boolean;
  /** Highest event sequence observed in the durable ledger during this precheck. */
  readonly cursor: number;
  readonly scannedEvents: number;
  readonly verdict: ResumePrecheckVerdict;
  readonly blockKind?: ResumePrecheckBlockKind;
  readonly blockingEventId?: string;
  readonly blockingEventAt?: string;
  readonly blockingEventSequence?: number;
  readonly reason: string;
  readonly owner?: string;
  readonly deadlineAt?: string;
  readonly boardDrift?: {
    readonly expectedVersion?: string;
    readonly currentVersion?: string;
    readonly expectedCommit?: string;
    readonly currentCommit?: string;
  };
  readonly allowedEventIds?: readonly string[];
}

export class ResumePrecheckBlockedError extends Error {
  readonly precheck: ResumePrecheckRecord;
  constructor(precheck: ResumePrecheckRecord) {
    const eventPart = precheck.blockingEventId ? ` event=${precheck.blockingEventId}` : '';
    const ownerPart = precheck.owner ? ` owner=${precheck.owner}` : '';
    const deadlinePart = precheck.deadlineAt ? ` deadline=${precheck.deadlineAt}` : '';
    super(`resume precheck blocked (${precheck.blockKind}): ${precheck.reason}${eventPart}${ownerPart}${deadlinePart}`);
    this.name = 'ResumePrecheckBlockedError';
    this.precheck = precheck;
  }
}

const INTERNAL_LIFECYCLE_TYPES = new Set([
  'node-arrival',
  'node-start',
  'node-end',
  'node-leave',
  'node-progress',
  'node-heartbeat',
  'graph.precondition.check',
  'graph.precondition.fill',
  'graph.precondition.blocked',
  'release-stage',
]);

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export interface ClassifiedExternalEvent {
  readonly blocking: boolean;
  readonly internal: boolean;
  readonly kind?: ExternalBlockingKind;
  readonly reason: string;
  readonly owner?: string;
  readonly deadlineAt?: string;
}

/** Classify a durable run event ledger entry for pre-resume policy evaluation. */
export function classifyExternalResumeEvent(event: GraphEvent): ClassifiedExternalEvent {
  const type = event.type.trim().toLowerCase();
  const data = asRecord(event.data);
  const owner = nonEmptyString(data.owner) ?? nonEmptyString(data.realOwner) ?? nonEmptyString(data.actor);
  const deadlineAt = nonEmptyString(data.deadlineAt) ?? nonEmptyString(data.deadline) ?? nonEmptyString(data.dueAt);
  const explicitReason = nonEmptyString(data.reason) ?? nonEmptyString(data.detail) ?? nonEmptyString(data.message);

  const action = nonEmptyString(data.action)?.toLowerCase();
  const impact = nonEmptyString(data.impact)?.toLowerCase();

  if (
    /^(?:external\.|run\.|approval\.|policy\.)?cancel(?:led|ed|lation)?$/u.test(type)
    || data.cancel === true
    || data.cancelled === true
    || action === 'cancel'
  ) {
    return {
      blocking: true,
      internal: false,
      kind: 'cancelled',
      reason: explicitReason ?? `external cancellation event (${event.type})`,
      owner,
      deadlineAt,
    };
  }

  if (
    /\brevok(?:e|ed|ation)\b/u.test(type)
    || /^(?:permission|approval|authority|credential)\.revoked$/u.test(type)
    || data.revoked === true
    || action === 'revoke'
  ) {
    return {
      blocking: true,
      internal: false,
      kind: 'permission-revoked',
      reason: explicitReason ?? `permission/approval revocation event (${event.type})`,
      owner,
      deadlineAt,
    };
  }

  if (
    /\bdestructive\b/u.test(type)
    || data.destructive === true
    || impact === 'destructive'
  ) {
    return {
      blocking: true,
      internal: false,
      kind: 'destructive-impact',
      reason: explicitReason ?? `destructive impact event (${event.type})`,
      owner,
      deadlineAt,
    };
  }

  // The release graph records its own successful npm publication before later approvals.
  // This is not a new external publication while the run was paused.
  if (type === 'release.published' && event.source.kind === 'node'
    && typeof event.source.nodeId === 'string' && event.source.nodeId.length > 0
    && data.releaseRunId === event.runId && data.externalPublish !== true
    && impact !== 'external-publish' && data.boardDrift !== true && data.changesAllowedScope !== true) {
    return { blocking: false, internal: true, reason: 'same-run release publication announcement' };
  }

  if (
    /\bexternal[._-]?publish(?:ed)?\b|\bpublish(?:ed)?[._-]?impact\b|\brelease[._-]published\b/u.test(type)
    || data.externalPublish === true
    || impact === 'external-publish'
  ) {
    return {
      blocking: true,
      internal: false,
      kind: 'external-publish-impact',
      reason: explicitReason ?? `external publish impact event (${event.type})`,
      owner,
      deadlineAt,
    };
  }

  if (
    /^(?:board|edition|release)[._-]drift$/u.test(type)
    || data.boardDrift === true
    || data.changesAllowedScope === true
  ) {
    return {
      blocking: true,
      internal: false,
      kind: 'board-drift',
      reason: explicitReason ?? `board/scope drift event (${event.type})`,
      owner,
      deadlineAt,
    };
  }

  if (INTERNAL_LIFECYCLE_TYPES.has(type)) {
    return { blocking: false, internal: true, reason: `internal lifecycle event (${event.type})` };
  }

  return {
    blocking: false,
    internal: false,
    reason: explicitReason ?? `within-scope external event (${event.type})`,
    owner,
    deadlineAt,
  };
}

function resolveOwner(
  eventOwner: string | undefined,
  state: GraphRunState,
  options?: ResumePrecheckOptions,
): string {
  return eventOwner
    ?? nonEmptyString(options?.board?.owner)
    ?? nonEmptyString(options?.defaultOwner)
    ?? nonEmptyString(state.s2CorrectionOwnerId)
    ?? nonEmptyString(state.s2RunOwnerId)
    ?? 'OP';
}

function resolveDeadline(
  eventDeadline: string | undefined,
  now: Date,
  options?: ResumePrecheckOptions,
): string {
  return eventDeadline
    ?? nonEmptyString(options?.board?.deadlineAt)
    ?? nonEmptyString(options?.defaultDeadlineAt)
    ?? new Date(now.getTime() + 30 * 60_000).toISOString();
}

export function evaluateResumePrecheck(params: {
  readonly root: string;
  readonly state: GraphRunState;
  readonly options?: ResumePrecheckOptions;
}): ResumePrecheckRecord {
  const { root, state, options } = params;
  const now = options?.now?.() ?? new Date();
  const checkedAt = now.toISOString();
  const ledgerPath = graphRunEventLedgerPath(root, state.graphId, state.runId);
  const startCursor = options?.afterSequence ?? state.resumePrecheckCursor ?? 0;
  const hasRecordedEvents = state.graphEventSequence !== undefined && state.graphEventSequence > 0;
  const requireLedger = options?.requireEventLedger
    ?? (state.dryRun ? false : Boolean(options) || hasRecordedEvents);

  const ledgerPresent = existsSync(ledgerPath);
  let allEvents: GraphEvent[] = [];

  if (!ledgerPresent) {
    if (requireLedger) {
      return {
        checkedAt,
        runId: state.runId,
        graphId: state.graphId,
        ledgerPath,
        ledgerPresent: false,
        cursor: startCursor,
        scannedEvents: 0,
        verdict: 'blocked',
        blockKind: 'ledger-missing',
        reason: 'durable run event ledger is missing — absence of ledger is never inferred as pass',
        owner: resolveOwner(undefined, state, options),
        deadlineAt: resolveDeadline(undefined, now, options),
      };
    }
  } else {
    try {
      allEvents = readGraphRunEvents(ledgerPath, 0);
    } catch (error) {
      return {
        checkedAt,
        runId: state.runId,
        graphId: state.graphId,
        ledgerPath,
        ledgerPresent: true,
        cursor: startCursor,
        scannedEvents: 0,
        verdict: 'blocked',
        blockKind: 'ledger-corrupt',
        reason: `durable run event ledger is unreadable or corrupt: ${error instanceof Error ? error.message : String(error)}`,
        owner: resolveOwner(undefined, state, options),
        deadlineAt: resolveDeadline(undefined, now, options),
      };
    }

    const wrongRunEvent = allEvents.find((event) => event.runId !== state.runId);
    if (wrongRunEvent) {
      return {
        checkedAt,
        runId: state.runId,
        graphId: state.graphId,
        ledgerPath,
        ledgerPresent: true,
        cursor: startCursor,
        scannedEvents: allEvents.length,
        verdict: 'blocked',
        blockKind: 'ledger-corrupt',
        blockingEventId: wrongRunEvent.eventId,
        blockingEventAt: wrongRunEvent.emittedAt,
        blockingEventSequence: wrongRunEvent.sequence,
        reason: `event ledger contains foreign runId ${wrongRunEvent.runId} (expected ${state.runId})`,
        owner: resolveOwner(undefined, state, options),
        deadlineAt: resolveDeadline(undefined, now, options),
      };
    }

    const tailSeq = allEvents.at(-1)?.sequence ?? 0;
    if (hasRecordedEvents && tailSeq < state.graphEventSequence!) {
      return {
        checkedAt,
        runId: state.runId,
        graphId: state.graphId,
        ledgerPath,
        ledgerPresent: true,
        cursor: tailSeq,
        scannedEvents: allEvents.length,
        verdict: 'blocked',
        blockKind: 'ledger-sequence-gap',
        reason: `durable run event ledger tail (${tailSeq}) is behind checkpoint graphEventSequence (${state.graphEventSequence})`,
        owner: resolveOwner(undefined, state, options),
        deadlineAt: resolveDeadline(undefined, now, options),
      };
    }
  }

  const tailSequence = allEvents.at(-1)?.sequence ?? startCursor;
  const scanned = allEvents.filter((event) => event.sequence > startCursor);
  const allowedEventIds: string[] = [];

  for (const event of scanned) {
    const classified = classifyExternalResumeEvent(event);
    if (classified.blocking && classified.kind) {
      return {
        checkedAt,
        runId: state.runId,
        graphId: state.graphId,
        ledgerPath,
        ledgerPresent,
        cursor: tailSequence,
        scannedEvents: scanned.length,
        verdict: 'blocked',
        blockKind: classified.kind,
        blockingEventId: event.eventId,
        blockingEventAt: event.emittedAt,
        blockingEventSequence: event.sequence,
        reason: classified.reason,
        owner: resolveOwner(classified.owner, state, options),
        deadlineAt: resolveDeadline(classified.deadlineAt, now, options),
      };
    }
    if (!classified.internal) {
      allowedEventIds.push(event.eventId);
    }
  }

  if (options?.board?.prerequisiteSatisfied === false) {
    const prereqId = nonEmptyString(options.board.prerequisiteId) ?? 'GRAPH-NODE-RESUME';
    return {
      checkedAt,
      runId: state.runId,
      graphId: state.graphId,
      ledgerPath,
      ledgerPresent,
      cursor: tailSequence,
      scannedEvents: scanned.length,
      verdict: 'blocked',
      blockKind: 'prerequisite-unmet',
      reason: `prerequisite ${prereqId} is not satisfied — cannot resume checkpoint`,
      owner: resolveOwner(undefined, state, options),
      deadlineAt: resolveDeadline(undefined, now, options),
    };
  }

  const expectedVersion = nonEmptyString(options?.board?.expectedVersion) ?? nonEmptyString(state.boardEdition?.version);
  const currentVersion = nonEmptyString(options?.board?.currentVersion);
  const expectedCommit = nonEmptyString(options?.board?.expectedCommit) ?? nonEmptyString(state.boardEdition?.commit);
  const currentCommit = nonEmptyString(options?.board?.currentCommit);
  const versionDrifted = Boolean(expectedVersion && currentVersion && expectedVersion !== currentVersion);
  const commitDrifted = Boolean(expectedCommit && currentCommit && expectedCommit !== currentCommit);

  if (versionDrifted || commitDrifted) {
    const diffs: string[] = [];
    if (versionDrifted) diffs.push(`board version ${expectedVersion} -> ${currentVersion}`);
    if (commitDrifted) diffs.push(`board commit ${expectedCommit} -> ${currentCommit}`);
    return {
      checkedAt,
      runId: state.runId,
      graphId: state.graphId,
      ledgerPath,
      ledgerPresent,
      cursor: tailSequence,
      scannedEvents: scanned.length,
      verdict: 'blocked',
      blockKind: 'board-drift',
      reason: `board/edition drift detected before resume (${diffs.join(', ')})`,
      owner: resolveOwner(undefined, state, options),
      deadlineAt: resolveDeadline(undefined, now, options),
      boardDrift: {
        ...(expectedVersion ? { expectedVersion } : {}),
        ...(currentVersion ? { currentVersion } : {}),
        ...(expectedCommit ? { expectedCommit } : {}),
        ...(currentCommit ? { currentCommit } : {}),
      },
    };
  }

  return {
    checkedAt,
    runId: state.runId,
    graphId: state.graphId,
    ledgerPath,
    ledgerPresent,
    cursor: tailSequence,
    scannedEvents: scanned.length,
    verdict: 'allow',
    reason: allowedEventIds.length
      ? `checkpoint resume allowed (${allowedEventIds.length} within-scope external event(s) verified)`
      : 'checkpoint resume allowed (no blocking external events or board drift)',
    ...(allowedEventIds.length ? { allowedEventIds } : {}),
  };
}
