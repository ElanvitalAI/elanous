// CHILD-HARNESS-BATCH-REMOTE-SPAWN-8 (0.4.16 · 워커 통합 마무리 12-15).
//
// S: the remote-batch-run record (runId · originHost · executionHost) is written only by `self send --run`
//    (src/harness/self-send-remote.ts), which needs a task-agent card with a parentHost. With no parentHost set on HQ,
//    the production run ledger holds no remote-batch-run row.
// C: the cross-host path that runs today is `eln fleet batch` placed off HQ: runFleetBatch → remote.run(host, …) over SSH
//    (src/worker/fleet-batch-remote.ts liveBatchRemote). That path leaves no run record naming where the goal ran.
// Q: how does a placed batch say which run it was, where it started and which host executed it — without touching the
//    batch or its SSH adapter?
// A: this wrapper around the BatchRemoteDispatch port. Every finished or lost `run()` appends one remote-batch-run row to
//    the batch run's ledger (the shared createRemoteBatchRunRecord identity ⊕ goalId · state · path). A record that cannot
//    be made (same host · refused or failed write) is one debug.log line — the batch result never changes.
// 세 얼굴: 관측 = the remote-batch-run row per remote attempt ⊕ `fleet-batch remote-run-record-skipped` debug lines ·
//          판단 근거 = the dispatch answer (finished · lost) and the host that answered it ·
//          수복과 인계 = the row's runId links the batch output (`[remote-batch-run]` line · --json runId) to the ledger.
import { debug } from '../debug/log.js';
import { randomUUID } from 'node:crypto';
import { createRemoteBatchRunRecord, type RemoteBatchRunRecord } from '../harness/remote-batch-run-record.js';
import { appendRunLedgerEntry, runLedgerDir } from '../self-implement/run-ledger.js';
import type { BatchGoal, BatchRemoteDispatch } from './fleet-batch.js';
import type { FleetHqIdentity } from './fleet-hq.js';

export interface FleetBatchRemoteRunRecord extends RemoteBatchRunRecord {
  /** Present on new attempt records; older ledger rows predate this field. */
  readonly lease?: string;
  readonly goalId: string;
  readonly state: 'finished' | 'lost';
  readonly path: 'fleet-batch';
}

export interface FleetBatchRunRecordOptions {
  /** The batch run id (fleet-cli `contract.run`) — the ledger file the rows land in. */
  readonly runId: string;
  /** The host the batch was started on. */
  readonly originHost: string;
  /** Default: the run ledger of this instance. */
  readonly ledgerDir?: string;
  /** Called after a row was appended. */
  readonly onRecord?: (record: FleetBatchRemoteRunRecord) => void;
}

/** Wrap a remote dispatch so each finished or lost run leaves one remote-batch-run row. Recording never fails the batch. */
export function withRemoteBatchRunRecord(remote: BatchRemoteDispatch, opts: FleetBatchRunRecordOptions): BatchRemoteDispatch {
  const record = (host: string, goal: BatchGoal, state: FleetBatchRemoteRunRecord['state'], lease: string): void => {
    const goalId = goal.id ?? '';
    try {
      const row: FleetBatchRemoteRunRecord = {
        ...createRemoteBatchRunRecord({ runId: opts.runId, originHost: opts.originHost, executionHost: host }),
        goalId, state, lease, path: 'fleet-batch',
      };
      appendRunLedgerEntry({ runId: opts.runId, event: 'remote-batch-run', data: { ...row } }, opts.ledgerDir ?? runLedgerDir());
      opts.onRecord?.(row);
    } catch (error) {
      debug.log('fleet-batch', 'remote-run-record-skipped', {
        runId: opts.runId, originHost: opts.originHost, executionHost: host, goalId, state,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  return {
    harvestAtHq: remote.harvestAtHq,
    shipsSpot: remote.shipsSpot,
    leaseMs: remote.leaseMs,
    ready: (host, signal) => remote.ready(host, signal),
    async run(host, goal, signal, renewClaim, onActivity, attemptLease) {
      const lease = attemptLease?.trim() || randomUUID();
      let answer: Awaited<ReturnType<BatchRemoteDispatch['run']>>;
      try {
        answer = await remote.run(host, goal, signal, renewClaim, onActivity, lease);
      } catch (error) {
        record(host, goal, 'lost', lease);
        throw error;
      }
      record(host, goal, answer.state, lease);
      return answer;
    },
  };
}

// FLEET-BATCH-REMOTE-PLACEMENT r2 — the worker half of the record. #46644 refuses a batch where the worker cannot resolve
// its own and the HQ alias identity («HQ identity unknown»), even a batch HQ already verified and dispatched here. HQ now
// carries its batch run id and an attempt id with the dispatch signal: the worker runs that batch here and leaves one
// dispatched-batch-run row under HQ's run id (the pair of HQ's remote-batch-run row). A worker that is itself the HQ, or a
// signal without a run id, uses ordinary placement. Every decision — honored or ignored — is one debug line.
export const batchDispatchEnv = {
  dispatched: 'ELANOUS_FLEET_BATCH_DISPATCHED',
  run: 'ELANOUS_FLEET_BATCH_DISPATCH_RUN',
  lease: 'ELANOUS_FLEET_BATCH_DISPATCH_LEASE',
} as const;

export type BatchDispatchDecision = 'honored' | 'ignored-hq' | 'ignored-no-run' | 'absent';

export interface DispatchedBatchRunRecord {
  readonly runId: string;
  readonly lease: string | null;
  readonly executionHost: string;
  readonly goalIds: readonly string[];
  readonly path: 'fleet-batch';
}

/** Honored (signal ⊕ HQ run id ⊕ this worker is not the HQ): the identity reads «other» — HQ verified this worker before it
 *  dispatched — and one dispatched-batch-run row lands under HQ's run id. Otherwise the identity is unchanged. */
export function acceptBatchDispatch<I extends { readonly hqIdentity: FleetHqIdentity }>(identity: I, input: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly executionHost: string;
  readonly goalIds: readonly string[];
  /** Default: the run ledger of this instance. */
  readonly ledgerDir?: string;
}): { readonly identity: Omit<I, 'hqIdentity'> & { readonly hqIdentity: FleetHqIdentity }; readonly decision: BatchDispatchDecision; readonly honored: boolean } {
  const runId = input.env[batchDispatchEnv.run]?.trim() || null;
  const lease = input.env[batchDispatchEnv.lease]?.trim() || null;
  const result = decideBatchDispatch(identity, input.env);
  const { decision } = result;
  let recordError: string | null = null;
  if (decision === 'honored') {
    const row: DispatchedBatchRunRecord = { runId: runId!, lease, executionHost: input.executionHost, goalIds: [...input.goalIds], path: 'fleet-batch' };
    try { appendRunLedgerEntry({ runId: runId!, event: 'dispatched-batch-run', data: { ...row } }, input.ledgerDir ?? runLedgerDir()); }
    catch (error) { recordError = error instanceof Error ? error.message : String(error); }
  }
  debug.log('fleet-batch', 'dispatch-signal', {
    decision, runId, lease, executionHost: input.executionHost, hqIdentity: identity.hqIdentity, goalIds: [...input.goalIds],
    ...(recordError ? { recordError } : {}),
  });
  return result;
}

/** Pure worker identity decision, also used before conductor placement. */
export function decideBatchDispatch<I extends { readonly hqIdentity: FleetHqIdentity }>(identity: I, env: Readonly<Record<string, string | undefined>>) {
  const runId = env[batchDispatchEnv.run]?.trim();
  const decision: BatchDispatchDecision = env[batchDispatchEnv.dispatched] !== '1' ? 'absent'
    : identity.hqIdentity === 'hq' ? 'ignored-hq'
      : !runId ? 'ignored-no-run'
        : 'honored';
  return decision === 'honored'
    ? { identity: { ...identity, hqIdentity: 'other' as const }, decision, honored: true }
    : { identity, decision, honored: false };
}
