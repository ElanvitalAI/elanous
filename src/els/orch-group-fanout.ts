// ELS-ORCH-GROUP-FANOUT (0.4.12 · 내부 문서 `ELS-ORCHESTRATION` §4-2):
// Envelope-backed group fan-out on top of ELS-ORCH-TASK-ENVELOPE (`MsgStore.post` + `correlationId` +
// `TaskResultEnvelope` + `MsgStore.collect`) with concurrency strictly bounded by `federation.yaml`
// `seats.<parent>.max_parallel`:
//
//   group spawn(N, cap = federation.yaml max_parallel) → collect-all(correlationId) → parent reduce.
//
// Design invariants:
// - Single source of truth for envelopes & receipts: every branch request/reply is stored in `MsgStore`
//   under the shared `correlationId`, and `MsgStore.collect` produces the authoritative resolution counts.
// - Hard parallelism cap: never more than `resolveGroupMaxParallel(...)` branches run concurrently.
// - Fault isolation: a throwing/failing branch records a `result: { state: 'failed' }` reply envelope
//   instead of aborting sibling branches; `optional: true` branches (e.g. optional aside branch in §5-1)
//   do not fail the reduced group verdict.

import { randomUUID } from 'node:crypto';
import type { CollectResult, Message, MsgStore, TaskResultArtifact, TaskResultEnvelope } from '../msg/msg-store.js';
import type { WorkspaceConfig } from './workspace-config.js';

export interface GroupFanoutBranch {
  /** Stable branch id within the group (e.g. 'news', 'market', 'sentiment'). */
  readonly id: string;
  /** Target seat / worker id receiving the task request envelope. */
  readonly to: string;
  /** Human-readable goal carried in the request envelope body. */
  readonly goal: string;
  /** Optional structured payload forwarded to the branch executor. */
  readonly payload?: unknown;
  /** Optional branch (§5-1 e.g. aside): failure is recorded but does not fail the group verdict. */
  readonly optional?: boolean;
}

export interface GroupBranchExecutionResult {
  readonly ok: boolean;
  readonly summary: string;
  readonly output?: unknown;
  readonly artifacts?: readonly TaskResultArtifact[];
}

export interface GroupBranchOutcome {
  readonly branch: GroupFanoutBranch;
  readonly requestMessage: Message;
  readonly replyMessage: Message;
  readonly state: 'done' | 'failed';
  readonly summary: string;
  readonly output?: unknown;
  readonly artifacts: readonly TaskResultArtifact[];
  readonly startedAt: string;
  readonly finishedAt: string;
}

export interface GroupFanoutProgress {
  readonly correlationId: string;
  readonly branchId: string;
  readonly state: 'started' | 'done' | 'failed';
  readonly completed: number;
  readonly total: number;
  readonly inFlight: number;
  readonly done: number;
  readonly failed: number;
}

export interface GroupFanoutReducedDefault {
  readonly correlationId: string;
  readonly parentSeat: string;
  readonly ok: boolean;
  readonly maxParallel: number;
  readonly peakInFlight: number;
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly requiredFailed: number;
  readonly optionalFailed: number;
  readonly timedOut: boolean;
  readonly summaries: readonly { readonly branchId: string; readonly to: string; readonly state: 'done' | 'failed'; readonly summary: string }[];
  readonly artifacts: readonly TaskResultArtifact[];
}

export type GroupFanoutReducer<R> = (ctx: {
  readonly correlationId: string;
  readonly parentSeat: string;
  readonly maxParallel: number;
  readonly peakInFlight: number;
  readonly outcomes: readonly GroupBranchOutcome[];
  readonly collected: CollectResult;
  readonly defaultSummary: GroupFanoutReducedDefault;
}) => R | Promise<R>;

export interface GroupFanoutInput<R = GroupFanoutReducedDefault> {
  readonly store: MsgStore;
  /** Parent coordinator seat spawning the group (also used to look up `max_parallel` in federation config). */
  readonly parentSeat: string;
  readonly branches: readonly GroupFanoutBranch[];
  /** Parsed federation.yaml / workspace config providing `seats[parentSeat].max_parallel`. */
  readonly federation?: WorkspaceConfig;
  /** Optional caller cap — clamped so it can never exceed `federation.yaml` `max_parallel`. */
  readonly maxParallel?: number;
  /** Optional explicit correlationId; defaults to `group-<uuid>`. */
  readonly correlationId?: string;
  /** Join mode passed to `MsgStore.collect`; defaults to `'all'`. */
  readonly join?: 'all' | 'quorum' | 'first';
  readonly quorum?: number;
  readonly timeoutMs?: number;
  /** Branch runner executing one spawned branch given its persisted request envelope. */
  readonly runBranch: (branch: GroupFanoutBranch, request: Message) => Promise<GroupBranchExecutionResult>;
  /** Optional custom parent reducer; defaults to `defaultSummary`. */
  readonly reduce?: GroupFanoutReducer<R>;
  /** Optional progress observer (`0/N → N/N`). */
  readonly onProgress?: (event: GroupFanoutProgress) => void;
  /** Optional clock injection for deterministic tests. */
  readonly now?: () => Date;
}

export interface GroupFanoutResult<R = GroupFanoutReducedDefault> {
  readonly correlationId: string;
  readonly parentSeat: string;
  readonly maxParallel: number;
  readonly peakInFlight: number;
  readonly outcomes: readonly GroupBranchOutcome[];
  readonly collected: CollectResult;
  readonly reduced: R;
}

/**
 * Resolve the effective concurrency cap for a group fan-out from `federation.yaml` (`WorkspaceConfig`).
 * If both `federation` and `explicitCap` are supplied, the stricter (smaller) positive integer wins so
 * callers can never bypass a seat's declared `max_parallel` limit.
 */
export function resolveGroupMaxParallel(
  federation: WorkspaceConfig | undefined,
  parentSeat: string,
  explicitCap?: number,
): number {
  const seatCap = federation?.seats[parentSeat]?.max_parallel;
  const normalizedSeatCap = typeof seatCap === 'number' && Number.isFinite(seatCap) && seatCap >= 1
    ? Math.floor(seatCap)
    : undefined;
  const normalizedExplicit = typeof explicitCap === 'number' && Number.isFinite(explicitCap) && explicitCap >= 1
    ? Math.floor(explicitCap)
    : undefined;

  if (normalizedSeatCap !== undefined && normalizedExplicit !== undefined) {
    return Math.min(normalizedSeatCap, normalizedExplicit);
  }
  if (normalizedSeatCap !== undefined) return normalizedSeatCap;
  if (normalizedExplicit !== undefined) return normalizedExplicit;
  return 1; // 출처: ELS-ORCH-GROUP-FANOUT — fail-closed default when neither federation.yaml nor caller specifies max_parallel
}

function buildDefaultSummary(
  correlationId: string,
  parentSeat: string,
  maxParallel: number,
  peakInFlight: number,
  outcomes: readonly GroupBranchOutcome[],
  collected: CollectResult,
): GroupFanoutReducedDefault {
  let done = 0;
  let failed = 0;
  let requiredFailed = 0;
  let optionalFailed = 0;
  const artifacts: TaskResultArtifact[] = [];
  const summaries = outcomes.map((o) => {
    if (o.state === 'done') {
      done += 1;
    } else {
      failed += 1;
      if (o.branch.optional) optionalFailed += 1;
      else requiredFailed += 1;
    }
    artifacts.push(...o.artifacts);
    return { branchId: o.branch.id, to: o.branch.to, state: o.state, summary: o.summary };
  });
  return {
    correlationId,
    parentSeat,
    ok: !collected.timedOut && requiredFailed === 0,
    maxParallel,
    peakInFlight,
    total: outcomes.length,
    done,
    failed,
    requiredFailed,
    optionalFailed,
    timedOut: collected.timedOut,
    summaries,
    artifacts,
  };
}

/**
 * Execute an envelope-backed group fan-out:
 * 1. Resolve `max_parallel` from `federation.yaml` (`seats[parentSeat].max_parallel`).
 * 2. Spawn up to `maxParallel` branches concurrently, posting one `MsgStore` task request envelope per
 *    branch under the shared `correlationId`, recording `delivered` → `started` → `done` receipts, and
 *    persisting each branch's structured `TaskResultEnvelope` reply.
 * 3. Collect replies via `MsgStore.collect(correlationId, { join })`.
 * 4. Run parent `reduce` over collected replies and branch outcomes.
 */
export async function runGroupFanout<R = GroupFanoutReducedDefault>(
  input: GroupFanoutInput<R>,
): Promise<GroupFanoutResult<R>> {
  const { store, parentSeat, branches, federation, runBranch, onProgress } = input;
  if (!parentSeat || !parentSeat.trim()) throw new Error('parentSeat is required');

  const seenBranchIds = new Set<string>();
  for (const branch of branches) {
    if (!branch.id || !branch.id.trim()) throw new Error('branch.id is required');
    if (!branch.to || !branch.to.trim()) throw new Error(`branch ${branch.id}: target seat 'to' is required`);
    if (seenBranchIds.has(branch.id)) throw new Error(`duplicate branch id: ${branch.id}`);
    seenBranchIds.add(branch.id);
  }

  const now = input.now ?? (() => new Date());
  const correlationId = input.correlationId?.trim() || `group-${randomUUID().slice(0, 12)}`;
  const maxParallel = resolveGroupMaxParallel(federation, parentSeat, input.maxParallel);

  const outcomes: Array<GroupBranchOutcome | undefined> = new Array(branches.length);
  let nextIndex = 0;
  let inFlight = 0;
  let peakInFlight = 0;
  let completed = 0;
  let doneCount = 0;
  let failedCount = 0;

  const emitProgress = (branchId: string, state: 'started' | 'done' | 'failed'): void => {
    if (!onProgress) return;
    try {
      onProgress({
        correlationId,
        branchId,
        state,
        completed,
        total: branches.length,
        inFlight,
        done: doneCount,
        failed: failedCount,
      });
    } catch {
      /* progress observer must never abort group execution */
    }
  };

  const executeOne = async (index: number): Promise<void> => {
    const branch = branches[index]!;
    inFlight += 1;
    if (inFlight > peakInFlight) peakInFlight = inFlight;
    const startedAt = now().toISOString();

    const requestMessage = store.post({
      from: parentSeat,
      to: branch.to,
      kind: 'request',
      intent: 'request',
      body: branch.goal,
      correlationId,
      refs: [`group:${correlationId}`, `branch:${branch.id}`],
    });
    store.recordReceipt({
      messageId: requestMessage.id,
      recipient: branch.to,
      state: 'delivered',
      source: 'cli',
      evidence: `group-fanout:${branch.id}`,
    });
    store.recordReceipt({
      messageId: requestMessage.id,
      recipient: branch.to,
      state: 'started',
      source: 'cli',
      evidence: `group-fanout:${branch.id}`,
    });
    emitProgress(branch.id, 'started');

    let execResult: GroupBranchExecutionResult;
    try {
      execResult = await runBranch(branch, requestMessage);
    } catch (error) {
      execResult = {
        ok: false,
        summary: error instanceof Error ? error.message : String(error),
      };
    } finally {
      inFlight -= 1;
    }

    const finishedAt = now().toISOString();
    const state: 'done' | 'failed' = execResult.ok ? 'done' : 'failed';
    const artifacts: readonly TaskResultArtifact[] = execResult.artifacts ? [...execResult.artifacts] : [];
    const envelopeResult: TaskResultEnvelope = {
      state,
      summary: execResult.summary,
      ...(artifacts.length > 0 ? { artifacts: [...artifacts] } : {}),
    };

    const replyMessage = store.post({
      from: branch.to,
      to: parentSeat,
      kind: 'reply',
      replyTo: requestMessage.id,
      correlationId,
      body: execResult.summary,
      result: envelopeResult,
      refs: [`group:${correlationId}`, `branch:${branch.id}`],
    });
    store.recordReceipt({
      messageId: requestMessage.id,
      recipient: branch.to,
      state: 'done',
      source: 'cli',
      evidence: `reply:${replyMessage.id}`,
    });

    completed += 1;
    if (state === 'done') doneCount += 1;
    else failedCount += 1;
    emitProgress(branch.id, state);

    outcomes[index] = {
      branch,
      requestMessage,
      replyMessage,
      state,
      summary: execResult.summary,
      ...(execResult.output !== undefined ? { output: execResult.output } : {}),
      artifacts,
      startedAt,
      finishedAt,
    };
  };

  const workerCount = Math.min(maxParallel, branches.length);
  const workers: Array<Promise<void>> = [];
  for (let w = 0; w < workerCount; w += 1) {
    workers.push((async () => {
      while (nextIndex < branches.length) {
        const idx = nextIndex;
        nextIndex += 1;
        await executeOne(idx);
      }
    })());
  }
  await Promise.all(workers);

  const finalizedOutcomes = outcomes as GroupBranchOutcome[];
  const collected = branches.length === 0
    ? { replies: [], receipts: {}, done: 0, failed: 0, pending: 0, timedOut: false }
    : await store.collect(correlationId, {
        join: input.join ?? 'all',
        ...(input.quorum !== undefined ? { quorum: input.quorum } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      });

  const defaultSummary = buildDefaultSummary(
    correlationId,
    parentSeat,
    maxParallel,
    peakInFlight,
    finalizedOutcomes,
    collected,
  );
  const reduced = input.reduce
    ? await input.reduce({
        correlationId,
        parentSeat,
        maxParallel,
        peakInFlight,
        outcomes: finalizedOutcomes,
        collected,
        defaultSummary,
      })
    : (defaultSummary as unknown as R);

  return {
    correlationId,
    parentSeat,
    maxParallel,
    peakInFlight,
    outcomes: finalizedOutcomes,
    collected,
    reduced,
  };
}

// Read-only device inquiries have no seat mailbox. Keep raw replies and the
// instruction out of persistent envelopes and reduce only allowlisted fields.
export interface DeviceHand {
  readonly host: string;
  readonly os: string;
  readonly route: 'local' | 'tailnet' | 'vm';
  readonly unavailable?: boolean;
}

export type DeviceCardMetric = 'tabs' | 'panes' | 'instruction';
type DeviceReceipt = DeviceHand & { count?: number; ok?: true; reason?: 'unreachable' | 'timeout' | 'invalid-response' | 'unavailable' };

export async function collectDeviceCard(hands: readonly DeviceHand[], metric: DeviceCardMetric, timeoutMs: number,
  read: (hand: DeviceHand) => Promise<number | boolean | undefined>) {
  const receipts = await Promise.all(hands.map(async (hand): Promise<DeviceReceipt> => {
    if (hand.unavailable) return { ...hand, reason: 'unavailable' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<DeviceReceipt>(resolve => {
        timer = setTimeout(() => resolve({ ...hand, reason: 'timeout' }), timeoutMs);
      });
      const result = read(hand).then((value): DeviceReceipt => {
        if (metric === 'instruction') {
          return value === true ? { ...hand, ok: true } : { ...hand, reason: 'invalid-response' };
        }
        return typeof value === 'number' ? { ...hand, count: value } : { ...hand, reason: 'invalid-response' };
      });
      return await Promise.race([result, deadline]);
    } catch {
      return { ...hand, reason: 'unreachable' };
    } finally {
      clearTimeout(timer);
    }
  }));
  return { kind: 'device-receipts' as const, metric, receipts };
}
