// RELEASE-GRAPH-REVISION-GUARD (내부 문서 `RELEASE-CLI-GRAPH-V2` · GAP row 33):
// Durable append-only ledger (`<runId>.revisions.jsonl`) for release graph revisions,
// shared `(cutSha, graphRevision)` guard across release CLI/runner surfaces,
// two-phase atomic CAS `branch-owner-transfer`, crash recovery, and node-local receipt reuse.
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface GraphRevisionRef {
  readonly revisionId: string;
  readonly seq: number;
}

export interface GraphRevisionEvent {
  readonly kind: 'graph-revision';
  readonly runId: string;
  readonly version: string;
  readonly cutSha: string;
  readonly parentRevision: string | null;
  readonly revisionId: string;
  readonly seq: number;
  readonly sourceCommit: string;
  readonly graphSha: string;
  readonly recipesSha: string;
  readonly changedPaths: readonly string[];
  readonly reason: string;
  readonly approvedBy: string;
  readonly at: string;
}

export type BranchOwnerTransferPhase = 'prepared' | 'committed' | 'aborted' | 'quarantined';

export interface BranchOwnerTransferEvent {
  readonly kind: 'branch-owner-transfer';
  readonly branch: string;
  readonly fromRunId: string;
  readonly toRunId: string;
  readonly cutSha: string;
  readonly graphRevision: GraphRevisionRef;
  readonly oldTip: string;
  readonly newTip: string;
  readonly approvedBy: string;
  readonly reason: string;
  readonly at: string;
  readonly phase: BranchOwnerTransferPhase;
}

export type ReleaseRevisionLedgerEvent = GraphRevisionEvent | BranchOwnerTransferEvent;

export interface CutGraphRevisionPair {
  readonly cutSha: string;
  readonly graphRevision: GraphRevisionRef | null;
}

export interface ResolvedGraphRevisionState {
  readonly ok: true;
  readonly runId: string | null;
  readonly version: string | null;
  readonly cutSha: string | null;
  readonly activeRevision: GraphRevisionEvent | null;
  readonly graphRevision: GraphRevisionRef | null;
  readonly revisions: readonly GraphRevisionEvent[];
  readonly transfers: readonly BranchOwnerTransferEvent[];
  readonly branchOwnerRunId: string | null;
  readonly pendingTransfer: BranchOwnerTransferEvent | null;
  readonly quarantined: boolean;
  readonly quarantineReason?: string;
}

export interface ResolvedGraphRevisionFailure {
  readonly ok: false;
  readonly code:
    | 'malformed-ledger'
    | 'run-id-mismatch'
    | 'cut-sha-mismatch'
    | 'seq-out-of-order'
    | 'parent-revision-mismatch'
    | 'duplicate-revision-id'
    | 'commit-unreachable';
  readonly reason: string;
}

export type ResolveGraphRevisionResult = ResolvedGraphRevisionState | ResolvedGraphRevisionFailure;

export interface ResolveGraphRevisionOptions {
  readonly expectedRunId?: string;
  readonly expectedCutSha?: string;
  readonly isCommitReachable?: (sourceCommit: string, cutSha: string) => boolean;
}

export interface RecordGraphRevisionInput {
  readonly runId: string;
  readonly version: string;
  readonly cutSha: string;
  readonly parentRevision: string | null;
  readonly sourceCommit: string;
  readonly graphSha: string;
  readonly recipesSha: string;
  readonly changedPaths: readonly string[];
  readonly reason: string;
  readonly approvedBy: string;
  readonly at?: string;
  readonly revisionId?: string;
}

export interface GuardCheckResult {
  readonly ok: boolean;
  readonly code?:
    | 'ledger-invalid'
    | 'branch-quarantined'
    | 'transfer-pending'
    | 'cut-sha-mismatch'
    | 'revision-mismatch'
    | 'commit-not-descendant';
  readonly reason?: string;
}

export interface BranchOwnerTransferInput {
  readonly branch: string;
  readonly fromRunId: string;
  readonly toRunId: string;
  readonly fromRunStatus: 'running' | 'completed' | 'failed' | 'aborted';
  readonly activeOwnerClaims?: readonly string[];
  readonly cutSha: string;
  readonly graphRevision: GraphRevisionRef;
  readonly oldTip: string;
  readonly newTip: string;
  readonly approvedBy: string;
  readonly reason: string;
  readonly at?: string;
}

export interface BranchTransferRefDeps {
  readonly readRef: (branch: string) => string | null;
  readonly compareAndSwapRef: (branch: string, expectedOldTip: string, newTip: string) => boolean;
  readonly now?: () => string;
}

export interface BranchOwnerTransferResult {
  readonly ok: boolean;
  readonly phase?: BranchOwnerTransferPhase;
  readonly reason?: string;
  readonly prepared?: BranchOwnerTransferEvent;
  readonly final?: BranchOwnerTransferEvent;
}

export interface NodeReceiptFingerprint {
  readonly node: string;
  readonly resolvedInputDigest: string;
  readonly nodeSpecDigest: string;
}

export function revisionLedgerPath(runDir: string, runId: string): string {
  return join(runDir, `${runId}.revisions.jsonl`);
}

function normalizeSha(sha: string): string {
  return sha.trim().toLowerCase();
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function withLedgerLock<T>(ledgerPath: string, fn: () => T): T {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const lockPath = `${ledgerPath}.lock`;
  let fd: number | undefined;
  try {
    fd = openSync(lockPath, 'wx');
    writeSync(fd, `${process.pid} ${new Date().toISOString()}\n`);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    throw new Error(`revision ledger lock busy at ${lockPath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return fn();
  } finally {
    try { unlinkSync(lockPath); } catch { /* ignore */ }
  }
}

function appendDurableJsonLine(ledgerPath: string, event: ReleaseRevisionLedgerEvent): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const fd = openSync(ledgerPath, 'a');
  try {
    writeSync(fd, `${JSON.stringify(event)}\n`, undefined, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function readLedgerEvents(ledgerPath: string): { ok: true; events: ReleaseRevisionLedgerEvent[] } | ResolvedGraphRevisionFailure {
  if (!existsSync(ledgerPath)) return { ok: true, events: [] };
  const raw = readFileSync(ledgerPath, 'utf8');
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  const events: ReleaseRevisionLedgerEvent[] = [];
  for (let idx = 0; idx < lines.length; idx++) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[idx]!);
    } catch (err) {
      return {
        ok: false,
        code: 'malformed-ledger',
        reason: `line ${idx + 1}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
      };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, code: 'malformed-ledger', reason: `line ${idx + 1}: event must be an object` };
    }
    const kind = (parsed as { kind?: unknown }).kind;
    if (kind !== 'graph-revision' && kind !== 'branch-owner-transfer') {
      return { ok: false, code: 'malformed-ledger', reason: `line ${idx + 1}: unknown event kind "${String(kind)}"` };
    }
    events.push(parsed as ReleaseRevisionLedgerEvent);
  }
  return { ok: true, events };
}

/**
 * Fold the append-only revision ledger into the active `(cutSha, graphRevision)` pair,
 * branch owner, and pending/quarantined transfer state. Shared by `release run`, `cut-branch`,
 * `resume`, and `status` so every CLI/runner surface enforces the exact same invariant.
 */
export function resolveGraphRevisionState(
  ledgerPath: string,
  options: ResolveGraphRevisionOptions = {},
): ResolveGraphRevisionResult {
  const loaded = readLedgerEvents(ledgerPath);
  if (!loaded.ok) return loaded;

  const expectedRunId = options.expectedRunId?.trim();
  const expectedCutSha = options.expectedCutSha ? normalizeSha(options.expectedCutSha) : undefined;

  let runId: string | null = expectedRunId ?? null;
  let version: string | null = null;
  let cutSha: string | null = expectedCutSha ?? null;
  let activeRevision: GraphRevisionEvent | null = null;
  const revisions: GraphRevisionEvent[] = [];
  const transfers: BranchOwnerTransferEvent[] = [];
  const seenRevisionIds = new Set<string>();
  let branchOwnerRunId: string | null = expectedRunId ?? null;
  let pendingTransfer: BranchOwnerTransferEvent | null = null;
  let quarantined = false;
  let quarantineReason: string | undefined;

  for (const event of loaded.events) {
    if (event.kind === 'graph-revision') {
      const evRunId = event.runId?.trim();
      const evCutSha = event.cutSha ? normalizeSha(event.cutSha) : '';
      if (!evRunId || !evCutSha || !event.revisionId?.trim()) {
        return { ok: false, code: 'malformed-ledger', reason: 'graph-revision missing runId, cutSha, or revisionId' };
      }
      if (runId !== null && evRunId !== runId) {
        return { ok: false, code: 'run-id-mismatch', reason: `graph-revision runId ${evRunId} != ${runId}` };
      }
      if (cutSha !== null && evCutSha !== cutSha) {
        return { ok: false, code: 'cut-sha-mismatch', reason: `graph-revision cutSha ${evCutSha} != ${cutSha}` };
      }
      const expectedSeq = (activeRevision?.seq ?? 0) + 1;
      if (event.seq !== expectedSeq) {
        return {
          ok: false,
          code: 'seq-out-of-order',
          reason: `graph-revision seq ${event.seq} != expected ${expectedSeq}`,
        };
      }
      const expectedParent = activeRevision?.revisionId ?? null;
      if ((event.parentRevision ?? null) !== expectedParent) {
        return {
          ok: false,
          code: 'parent-revision-mismatch',
          reason: `graph-revision parentRevision ${String(event.parentRevision)} != expected ${String(expectedParent)}`,
        };
      }
      if (seenRevisionIds.has(event.revisionId)) {
        return {
          ok: false,
          code: 'duplicate-revision-id',
          reason: `duplicate revisionId ${event.revisionId} (restorations must mint a new unique revisionId)`,
        };
      }
      if (options.isCommitReachable && !options.isCommitReachable(event.sourceCommit, evCutSha)) {
        return {
          ok: false,
          code: 'commit-unreachable',
          reason: `sourceCommit ${event.sourceCommit} is not reachable on cut branch ${evCutSha}`,
        };
      }
      runId = evRunId;
      version = event.version;
      cutSha = evCutSha;
      if (branchOwnerRunId === null) branchOwnerRunId = evRunId;
      seenRevisionIds.add(event.revisionId);
      revisions.push(event);
      activeRevision = event;
    } else {
      transfers.push(event);
      if (event.phase === 'prepared') {
        pendingTransfer = event;
      } else if (event.phase === 'committed') {
        branchOwnerRunId = event.toRunId;
        pendingTransfer = null;
      } else if (event.phase === 'aborted') {
        pendingTransfer = null;
      } else if (event.phase === 'quarantined') {
        pendingTransfer = null;
        quarantined = true;
        quarantineReason = event.reason;
      }
    }
  }

  return {
    ok: true,
    runId,
    version,
    cutSha,
    activeRevision,
    graphRevision: activeRevision ? { revisionId: activeRevision.revisionId, seq: activeRevision.seq } : null,
    revisions,
    transfers,
    branchOwnerRunId,
    pendingTransfer,
    quarantined,
    ...(quarantineReason ? { quarantineReason } : {}),
  };
}

/**
 * Append a new `graph-revision` event under the exclusive ledger lock with fsync.
 * Even an A→B→A graph restoration receives a fresh unique `revisionId` and incremented `seq`.
 */
export function recordGraphRevision(
  ledgerPath: string,
  input: RecordGraphRevisionInput,
  options: {
    readonly isCommitReachable?: (sourceCommit: string, cutSha: string) => boolean;
    readonly now?: () => string;
  } = {},
): GraphRevisionEvent {
  const runId = nonEmpty(input.runId, 'runId');
  const version = nonEmpty(input.version, 'version');
  const cutSha = normalizeSha(nonEmpty(input.cutSha, 'cutSha'));
  const sourceCommit = normalizeSha(nonEmpty(input.sourceCommit, 'sourceCommit'));
  const graphSha = normalizeSha(nonEmpty(input.graphSha, 'graphSha'));
  const recipesSha = normalizeSha(nonEmpty(input.recipesSha, 'recipesSha'));
  const reason = nonEmpty(input.reason, 'reason');
  const approvedBy = nonEmpty(input.approvedBy, 'approvedBy');

  return withLedgerLock(ledgerPath, () => {
    const state = resolveGraphRevisionState(ledgerPath, {
      expectedRunId: runId,
      expectedCutSha: cutSha,
      isCommitReachable: options.isCommitReachable,
    });
    if (!state.ok) throw new Error(`cannot record graph-revision: ${state.reason}`);
    if (state.quarantined) throw new Error(`branch is quarantined: ${state.quarantineReason ?? 'manual inspection required'}`);
    if (state.pendingTransfer) throw new Error('cannot record graph-revision while a branch-owner-transfer is prepared');

    const expectedParent = state.activeRevision?.revisionId ?? null;
    if ((input.parentRevision ?? null) !== expectedParent) {
      throw new Error(`stale parentRevision ${String(input.parentRevision)}; active head is ${String(expectedParent)}`);
    }
    if (options.isCommitReachable && !options.isCommitReachable(sourceCommit, cutSha)) {
      throw new Error(`sourceCommit ${sourceCommit} is not reachable on cut branch ${cutSha}`);
    }

    const seq = (state.activeRevision?.seq ?? 0) + 1;
    // 출처: RELEASE-GRAPH-REVISION-GUARD — 6 random bytes (12 hex chars) guarantees distinct revisionId even for A→B→A restoration.
    const revisionId = input.revisionId?.trim() || `rev-${seq}-${randomBytes(6).toString('hex')}`;
    if (state.revisions.some((r) => r.revisionId === revisionId)) {
      throw new Error(`duplicate revisionId ${revisionId}`);
    }

    const event: GraphRevisionEvent = {
      kind: 'graph-revision',
      runId,
      version,
      cutSha,
      parentRevision: expectedParent,
      revisionId,
      seq,
      sourceCommit,
      graphSha,
      recipesSha,
      changedPaths: [...input.changedPaths],
      reason,
      approvedBy,
      at: input.at ?? (options.now ? options.now() : new Date().toISOString()),
    };
    appendDurableJsonLine(ledgerPath, event);
    return event;
  });
}

/**
 * Enforce the `(cutSha, graphRevision)` guard before `release run`, `cut-branch`, `resume`, or repair append.
 * Note: branch tip advancement is allowed without marker commits when `isRepairDescendantOfCut` holds and
 * the `(cutSha, graphRevision)` pair matches.
 */
export function assertCutGraphRevisionGuard(
  state: ResolveGraphRevisionResult,
  expected: CutGraphRevisionPair & { readonly repairCommit?: string; readonly isCommitDescendantOfCut?: (commit: string, cutSha: string) => boolean },
): GuardCheckResult {
  if (!state.ok) return { ok: false, code: 'ledger-invalid', reason: state.reason };
  if (state.quarantined) return { ok: false, code: 'branch-quarantined', reason: state.quarantineReason ?? 'branch quarantined' };
  if (state.pendingTransfer) return { ok: false, code: 'transfer-pending', reason: 'unfinished prepared branch-owner-transfer must be recovered first' };

  const expectedCut = normalizeSha(expected.cutSha);
  if (state.cutSha !== null && state.cutSha !== expectedCut) {
    return { ok: false, code: 'cut-sha-mismatch', reason: `expected cutSha ${expectedCut}, ledger has ${state.cutSha}` };
  }

  const actualRev = state.graphRevision;
  const wantRev = expected.graphRevision;
  if (wantRev === null && actualRev !== null) {
    return {
      ok: false,
      code: 'revision-mismatch',
      reason: `stale revision: caller has none, ledger active head is ${actualRev.revisionId}#${actualRev.seq}`,
    };
  }
  if (wantRev !== null && (actualRev === null || actualRev.revisionId !== wantRev.revisionId || actualRev.seq !== wantRev.seq)) {
    return {
      ok: false,
      code: 'revision-mismatch',
      reason: `stale revision: expected ${wantRev.revisionId}#${wantRev.seq}, ledger has ${actualRev ? `${actualRev.revisionId}#${actualRev.seq}` : 'none'}`,
    };
  }

  if (expected.repairCommit && expected.isCommitDescendantOfCut) {
    if (!expected.isCommitDescendantOfCut(normalizeSha(expected.repairCommit), expectedCut)) {
      return {
        ok: false,
        code: 'commit-not-descendant',
        reason: `repair commit ${expected.repairCommit} is not descended from cutSha ${expectedCut}`,
      };
    }
  }
  return { ok: true };
}

/**
 * Two-phase atomic CAS `branch-owner-transfer` under the same ledger lock as `graph-revision`.
 * Rules (내부 문서 `RELEASE-CLI-GRAPH-V2` §4):
 * - `approvedBy` MUST be `OP`.
 * - Previous run (`fromRunId`) MUST be terminal `failed`.
 * - `(cutSha, graphRevision)` MUST match the active ledger head.
 * - Active owner claims MUST be empty or contain only `fromRunId`.
 * - Writes durable `prepared` first, then executes atomic CAS(`oldTip` -> `newTip`), then records `committed` or `aborted`.
 */
export function transferBranchOwner(
  ledgerPath: string,
  input: BranchOwnerTransferInput,
  deps: BranchTransferRefDeps,
): BranchOwnerTransferResult {
  const branch = nonEmpty(input.branch, 'branch');
  const fromRunId = nonEmpty(input.fromRunId, 'fromRunId');
  const toRunId = nonEmpty(input.toRunId, 'toRunId');
  const cutSha = normalizeSha(nonEmpty(input.cutSha, 'cutSha'));
  const oldTip = normalizeSha(nonEmpty(input.oldTip, 'oldTip'));
  const newTip = normalizeSha(nonEmpty(input.newTip, 'newTip'));
  const approvedBy = nonEmpty(input.approvedBy, 'approvedBy');
  const reason = nonEmpty(input.reason, 'reason');

  if (approvedBy !== 'OP') {
    return { ok: false, reason: `branch-owner-transfer requires approvedBy=OP (got "${approvedBy}")` };
  }
  if (input.fromRunStatus !== 'failed') {
    return { ok: false, reason: `fromRunId ${fromRunId} must be terminal failed (got "${input.fromRunStatus}")` };
  }
  if (fromRunId === toRunId) {
    return { ok: false, reason: 'toRunId must differ from fromRunId' };
  }
  const claims = (input.activeOwnerClaims ?? []).map((c) => c.trim()).filter(Boolean);
  const foreignClaim = claims.find((c) => c !== fromRunId);
  if (foreignClaim) {
    return { ok: false, reason: `active owner claim held by ${foreignClaim} (only ${fromRunId} allowed)` };
  }

  return withLedgerLock(ledgerPath, () => {
    const state = resolveGraphRevisionState(ledgerPath, { expectedCutSha: cutSha });
    const guard = assertCutGraphRevisionGuard(state, { cutSha, graphRevision: input.graphRevision });
    if (!guard.ok) return { ok: false, reason: guard.reason };

    const ts = () => input.at ?? (deps.now ? deps.now() : new Date().toISOString());
    const base = {
      kind: 'branch-owner-transfer' as const,
      branch,
      fromRunId,
      toRunId,
      cutSha,
      graphRevision: { ...input.graphRevision },
      oldTip,
      newTip,
      approvedBy,
      reason,
    };

    const prepared: BranchOwnerTransferEvent = { ...base, at: ts(), phase: 'prepared' };
    appendDurableJsonLine(ledgerPath, prepared);

    const swapped = deps.compareAndSwapRef(branch, oldTip, newTip);
    const observed = deps.readRef(branch);
    if (swapped && observed && normalizeSha(observed) === newTip) {
      const committed: BranchOwnerTransferEvent = { ...base, at: ts(), phase: 'committed' };
      appendDurableJsonLine(ledgerPath, committed);
      return { ok: true, phase: 'committed', prepared, final: committed };
    }

    const aborted: BranchOwnerTransferEvent = {
      ...base,
      reason: `${reason} (CAS failed: observed tip ${observed ?? 'missing'} != expected ${newTip})`,
      at: ts(),
      phase: 'aborted',
    };
    appendDurableJsonLine(ledgerPath, aborted);
    return { ok: false, phase: 'aborted', reason: aborted.reason, prepared, final: aborted };
  });
}

/**
 * Crash recovery for an unfinished `prepared` branch-owner-transfer:
 * - current tip == `newTip`  -> commit (`phase: 'committed'`)
 * - current tip == `oldTip`  -> abort (`phase: 'aborted'`)
 * - anything else            -> quarantine (`phase: 'quarantined'`) and halt fail-closed
 */
export function recoverPendingBranchTransfer(
  ledgerPath: string,
  deps: Pick<BranchTransferRefDeps, 'readRef' | 'now'>,
): BranchOwnerTransferResult {
  return withLedgerLock(ledgerPath, () => {
    const state = resolveGraphRevisionState(ledgerPath);
    if (!state.ok) return { ok: false, reason: state.reason };
    const pending = state.pendingTransfer;
    if (!pending) return { ok: true, reason: 'no pending branch-owner-transfer' };

    const observed = deps.readRef(pending.branch);
    const normObserved = observed ? normalizeSha(observed) : null;
    const at = deps.now ? deps.now() : new Date().toISOString();

    if (normObserved === normalizeSha(pending.newTip)) {
      const committed: BranchOwnerTransferEvent = { ...pending, at, phase: 'committed' };
      appendDurableJsonLine(ledgerPath, committed);
      return { ok: true, phase: 'committed', prepared: pending, final: committed };
    }
    if (normObserved === normalizeSha(pending.oldTip)) {
      const aborted: BranchOwnerTransferEvent = { ...pending, at, phase: 'aborted' };
      appendDurableJsonLine(ledgerPath, aborted);
      return { ok: true, phase: 'aborted', prepared: pending, final: aborted };
    }

    const quarantined: BranchOwnerTransferEvent = {
      ...pending,
      at,
      phase: 'quarantined',
      reason: `branch ${pending.branch} diverged during transfer (observed ${normObserved ?? 'missing'}, expected oldTip ${pending.oldTip} or newTip ${pending.newTip})`,
    };
    appendDurableJsonLine(ledgerPath, quarantined);
    return { ok: false, phase: 'quarantined', reason: quarantined.reason, prepared: pending, final: quarantined };
  });
}

/**
 * Completed receipt reuse contract (§2): reuse ONLY when `(node, resolvedInputDigest, nodeSpecDigest)` match.
 */
export function canReuseCompletedReceipt(
  previous: NodeReceiptFingerprint,
  current: NodeReceiptFingerprint,
): boolean {
  return (
    previous.node === current.node &&
    previous.resolvedInputDigest === current.resolvedInputDigest &&
    previous.nodeSpecDigest === current.nodeSpecDigest
  );
}

/**
 * Compute invalidated nodes = directly changed nodes plus all transitive downstream descendants.
 */
export function invalidatedNodes(
  edges: ReadonlyArray<readonly [from: string, to: string]>,
  changedNodes: Iterable<string>,
): Set<string> {
  const adj = new Map<string, string[]>();
  for (const [from, to] of edges) {
    const list = adj.get(from);
    if (list) list.push(to);
    else adj.set(from, [to]);
  }
  const invalid = new Set<string>();
  const queue: string[] = [];
  for (const node of changedNodes) {
    if (!invalid.has(node)) {
      invalid.add(node);
      queue.push(node);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of adj.get(cur) ?? []) {
      if (!invalid.has(next)) {
        invalid.add(next);
        queue.push(next);
      }
    }
  }
  return invalid;
}
