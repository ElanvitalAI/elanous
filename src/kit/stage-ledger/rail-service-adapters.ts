import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getGraphTriggerDispatchBinding, listGraphTriggerDispatchBindings } from '../../loops/graph-trigger-dispatch-lease.js';
import { applyRegistryPragmas } from '../../loops/trigger-tick-guard.js';
import { loadRailPolicy } from './rail.js';

const SCHEMA = 'rail-park@1';
const PARK_DIRECTORY = 'rail-park';
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

interface RailParkIdentity {
  readonly schema: typeof SCHEMA;
  readonly service: string;
  readonly workId: string;
  readonly startedVersion: string;
}

interface RailParkPosition extends RailParkIdentity {
  readonly epoch: number;
  readonly checkpointRef: string | null;
}

/** Receipts name the parked epoch and checkpoint, not the position after applying them. */
export type RailParkReceipt = RailParkPosition & (
  | { readonly kind: 'terminal'; readonly resultRef: string }
  | { readonly kind: 'resume'; readonly checkpointRef: string }
  | { readonly kind: 'requeue' }
);

type Receipt<Kind extends RailParkReceipt['kind']> = Extract<RailParkReceipt, { readonly kind: Kind }>;

/** One JSON row per service/workId. Commit the disposition and its receipt together. */
export type RailParkWork = RailParkPosition & (
  | { readonly state: 'parked'; readonly receipt: null }
  | { readonly state: 'terminal'; readonly receipt: Receipt<'terminal'> }
  | { readonly state: 'resumed'; readonly checkpointRef: string; readonly receipt: Receipt<'resume'> }
  | { readonly state: 'requeued'; readonly checkpointRef: null; readonly receipt: Receipt<'requeue'> }
);

export type RailParkReconciliation = {
  readonly effect: 'applied' | 'duplicate' | 'mismatch' | 'conflict';
  readonly work: RailParkWork;
};

export interface TriggerConsumptionRef {
  readonly triggerId: string;
  readonly graphId: string;
  readonly window: string;
  readonly dedupeKey: string;
  readonly workId: string;
  readonly fireStatus: string;
  readonly fireCount: number;
  readonly dispatchCount: number;
  readonly checkpointRef: string;
}

export interface TriggerRailParkInput {
  readonly stateRoot: string;
  readonly railStoreRoot?: string;
  readonly graphId: string;
  readonly window: string;
  readonly attempt?: number;
  readonly triggerKind?: 'condition' | 'cron';
  readonly triggerId?: string;
  readonly service?: string;
  readonly startedVersion: string;
  readonly epoch?: number;
}

export interface TriggerRailParkBinding {
  readonly work: RailParkWork;
  readonly created: boolean;
  readonly ledger: TriggerConsumptionRef;
}

export interface TriggerRailParkReconciliation extends RailParkReconciliation {
  readonly ledger: TriggerConsumptionRef;
}

function samePosition(a: RailParkPosition, b: RailParkPosition): boolean {
  return a.schema === b.schema && a.service === b.service && a.workId === b.workId
    && a.startedVersion === b.startedVersion && a.epoch === b.epoch && a.checkpointRef === b.checkpointRef;
}

function safeSegment(value: string, field: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new Error(`rail-park ${field} must match ${SAFE_SEGMENT.source}: ${value}`);
  return value;
}

/** Deterministic durable JSON row location for one (service, workId) pair. */
export function railParkWorkPath(storeRoot: string, service: string, workId: string): string {
  return join(resolve(storeRoot), PARK_DIRECTORY, safeSegment(service, 'service'), `${safeSegment(workId, 'workId')}.json`);
}

/** Read a stored rail-park@1 work row if present; throws on malformed JSON. */
export function readRailParkWork(file: string): RailParkWork | null {
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as RailParkWork;
}

/** Persist a rail-park@1 work row atomically in the caller's store directory. */
export function writeRailParkWork(file: string, work: RailParkWork): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  writeFileSync(tmp, `${JSON.stringify(work)}\n`);
  renameSync(tmp, file);
}

/** Serialize snapshot reads and work mutations across CLI and trigger processes.
 * JSON remains the durable record. SQLite releases the write lock if a process exits. */
export function withRailParkLedger<T>(storeRoot: string, work: () => T): T {
  const { policy, errors } = loadRailPolicy();
  if (!policy?.parkLedgerLockFile) throw new Error(`rail-park lock policy: ${errors.join(' · ') || 'missing park_ledger_lock_file'}`);
  const directory = join(resolve(storeRoot), PARK_DIRECTORY);
  mkdirSync(directory, { recursive: true });
  const db = new Database(join(directory, policy.parkLedgerLockFile));
  try {
    applyRegistryPragmas(db);
    return db.transaction(work).immediate();
  } finally {
    db.close();
  }
}

/** Read pre-existing JSON rows as well as new ones. Call under the ledger lock. */
export function readRailParkSnapshot(storeRoot: string, workId?: string): Map<string, RailParkWork> {
  if (workId !== undefined) safeSegment(workId, 'workId');
  const directory = join(resolve(storeRoot), PARK_DIRECTORY);
  const snapshot = new Map<string, RailParkWork>();
  for (const service of readdirSync(directory, { withFileTypes: true })) {
    if (!service.isDirectory()) continue;
    const files = workId === undefined ? readdirSync(join(directory, service.name)) : [`${workId}.json`];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const id = file.slice(0, -'.json'.length);
      const row = readRailParkWork(railParkWorkPath(storeRoot, service.name, id));
      if (!row) continue;
      if (row.schema !== SCHEMA || row.service !== service.name || row.workId !== id) {
        throw new Error(`rail-park identity mismatch in stored work row for ${id}`);
      }
      if (snapshot.has(id)) throw new Error(`rail-park conflicting stored owners for ${id}`);
      snapshot.set(id, row);
    }
  }
  return snapshot;
}

/** Pure reconciliation; callers persist the replacement only on `applied`. */
export function reconcileRailParkReceipt(work: RailParkWork, receipt: RailParkReceipt): RailParkReconciliation {
  const prior = work.receipt;
  if (!samePosition(prior ?? work, receipt)) return { effect: 'mismatch', work };
  if (prior) {
    const duplicate = prior.kind === receipt.kind
      && (prior.kind !== 'terminal' || (receipt.kind === 'terminal' && prior.resultRef === receipt.resultRef));
    return { effect: duplicate ? 'duplicate' : 'conflict', work };
  }

  switch (receipt.kind) {
    case 'terminal':
      return { effect: 'applied', work: { ...work, state: 'terminal', receipt } };
    case 'resume':
      return {
        effect: 'applied',
        work: { ...work, state: 'resumed', epoch: work.epoch + 1, checkpointRef: receipt.checkpointRef, receipt },
      };
    case 'requeue':
      return {
        effect: 'applied',
        work: { ...work, state: 'requeued', epoch: work.epoch + 1, checkpointRef: null, receipt },
      };
  }
}

/** Read and verify an in-flight trigger's stored consumption & dispatch identity without consuming it again. */
export function readTriggerConsumptionEntry(
  input: Pick<TriggerRailParkInput, 'stateRoot' | 'graphId' | 'window' | 'attempt' | 'triggerKind' | 'triggerId'>,
): TriggerConsumptionRef {
  const graphId = safeSegment(input.graphId, 'graphId');
  const attempt = input.attempt ?? 1;
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error(`rail-park trigger attempt must be >= 1: ${attempt}`);
  const triggerId = input.triggerId ?? `${input.triggerKind ?? 'condition'}:${graphId}`;
  const dedupeKey = `${input.window}#${attempt}`;
  const stateRoot = resolve(input.stateRoot);
  const binding = getGraphTriggerDispatchBinding({ triggerId, dedupeKey, graphId }, { registryRoot: stateRoot });
  if (!binding) throw new Error(`no stored trigger dispatch binding for ${triggerId}/${dedupeKey}`);

  const dbPath = join(stateRoot, 'graph-trigger-registry.db');
  const db = new Database(dbPath, { readonly: true });
  let fireRow: { status: string; run_id: string | null } | null = null;
  let fireCount = 0;
  try {
    applyRegistryPragmas(db);
    fireRow = db.query<{ status: string; run_id: string | null }, [string, string]>(
      'SELECT status, run_id FROM graph_trigger_fires WHERE graph_id = ? AND window = ?',
    ).get(graphId, input.window);
    const countRow = db.query<{ n: number }, [string, string]>(
      'SELECT count(*) AS n FROM graph_trigger_fires WHERE graph_id = ? AND window = ?',
    ).get(graphId, input.window);
    fireCount = countRow?.n ?? 0;
  } finally {
    db.close();
  }
  if (!fireRow || fireRow.run_id !== binding.runId) {
    throw new Error(`stored trigger fire ledger does not match dispatch binding for ${graphId}@${input.window}`);
  }
  const dispatchCount = listGraphTriggerDispatchBindings(graphId, { registryRoot: stateRoot })
    .filter(row => row.triggerId === triggerId && row.dedupeKey === dedupeKey).length;
  return {
    triggerId,
    graphId,
    window: input.window,
    dedupeKey,
    workId: binding.runId,
    fireStatus: fireRow.status,
    fireCount,
    dispatchCount,
    checkpointRef: `trigger-ledger:${graphId}/${dedupeKey}`,
  };
}

/**
 * Bind an in-flight trigger fire to the existing stored consumption ledger under `rail-park@1`.
 * Re-binding an already-parked trigger reloads its stored row and preserves the original `workId`.
 */
export function bindInFlightTriggerToLedger(input: TriggerRailParkInput): TriggerRailParkBinding {
  const ledger = readTriggerConsumptionEntry(input);
  const service = input.service ?? 'agent-trigger';
  const storeRoot = input.railStoreRoot ?? input.stateRoot;
  return withRailParkLedger(storeRoot, () => {
    const file = railParkWorkPath(storeRoot, service, ledger.workId);
    const existing = readRailParkSnapshot(storeRoot, ledger.workId).get(ledger.workId);
    if (existing) {
      if (existing.service !== service) {
        throw new Error(`rail-park identity mismatch in stored work row for ${ledger.workId}`);
      }
      return { work: existing, created: false, ledger };
    }
    const work: RailParkWork = {
      schema: SCHEMA,
      service,
      workId: ledger.workId,
      startedVersion: input.startedVersion,
      epoch: input.epoch ?? 0,
      checkpointRef: ledger.checkpointRef,
      state: 'parked',
      receipt: null,
    };
    writeRailParkWork(file, work);
    return { work, created: true, ledger };
  });
}

/**
 * Reconcile a parked trigger's rail receipt against its stored rail-park@1 row and consumption ledger,
 * persisting only on `applied` and returning `duplicate` on replay without consuming the trigger twice.
 */
export function reconcileInFlightTriggerReceipt(
  input: Omit<TriggerRailParkInput, 'startedVersion' | 'epoch'>,
  receipt: RailParkReceipt,
): TriggerRailParkReconciliation {
  const ledger = readTriggerConsumptionEntry(input);
  const service = input.service ?? 'agent-trigger';
  const storeRoot = input.railStoreRoot ?? input.stateRoot;
  return withRailParkLedger(storeRoot, () => {
    const file = railParkWorkPath(storeRoot, service, ledger.workId);
    const stored = readRailParkSnapshot(storeRoot, ledger.workId).get(ledger.workId);
    if (!stored || stored.service !== service) throw new Error(`no stored rail-park work row for ${service}/${ledger.workId}`);
    const result = reconcileRailParkReceipt(stored, receipt);
    if (result.effect === 'applied') writeRailParkWork(file, result.work);
    return { ...result, ledger };
  });
}
