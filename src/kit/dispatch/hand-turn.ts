/**
 * HAND-DSP-WIRE (HAND-CONTRACT §13): bridges `graphs/policies/dispatch.yaml` (hand_turn worker axis)
 * to the provider-neutral `src/graph-runner/hand-turn.ts` handler via an atomic SQLite instance claim store
 * and persistent selection/terminal receipts.
 */
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHandTurnHandler, type HandTurnTerminal } from '../../graph-runner/hand-turn.js';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import type { DifficultyTier } from '../../seat/model-by-difficulty.js';
import { pickWorkerByMix, type DispatchCell, type DispatchPolicy } from './index.js';

export type HandInstanceState = 'idle' | 'claimed' | 'broken' | 'cooldown';

export interface HandInstanceRegistration {
  readonly instanceId: string;
  readonly workerKind: string;
  readonly runtime: string;
  readonly host: string;
}

export interface HandInstanceClaim {
  readonly instanceId: string;
  readonly workerKind: string;
  readonly runtime: string;
  readonly host: string;
  readonly tier: DifficultyTier;
  readonly why: string;
  readonly claimId: string;
  readonly fenceToken: number;
  readonly runId: string;
  readonly nodeId: string;
  readonly cellId: string;
  readonly claimedAt: string;
}

export interface HandTurnSelectionReceipt {
  readonly receiptId: string;
  readonly runId: string;
  readonly nodeId: string;
  readonly cellId: string;
  readonly tier: DifficultyTier;
  readonly workerKind: string;
  readonly instanceId: string;
  readonly runtime: string;
  readonly host: string;
  readonly claimId: string;
  readonly fenceToken: number;
  readonly selectedAt: string;
  readonly outcome: string;
  readonly terminalStatus: string | null;
  readonly disposition: string | null;
  readonly completedAt: string | null;
}

export type ClaimInstanceResult =
  | { readonly ok: true; readonly claim: HandInstanceClaim }
  | { readonly ok: false; readonly reason: string; readonly boundary?: string };

/**
 * Atomic SQLite claim/fencing store for `hand.turn` worker instances.
 * Uses `BEGIN IMMEDIATE` so concurrent contenders for the same eligible pool get at most one winner
 * per instance, with monotonic `fence_token` validation at execution and completion boundaries.
 */
export class HandInstanceClaimStore {
  readonly db: Database;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hand_instances (
        instance_id TEXT PRIMARY KEY,
        worker_kind TEXT NOT NULL,
        runtime TEXT NOT NULL,
        host TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'idle',
        claim_id TEXT,
        fence_token INTEGER NOT NULL DEFAULT 0,
        claimed_run_id TEXT,
        claimed_node_id TEXT,
        claimed_cell_id TEXT,
        claimed_at TEXT,
        reset_at TEXT
      );
      CREATE TABLE IF NOT EXISTS hand_turn_receipts (
        receipt_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        cell_id TEXT NOT NULL,
        tier TEXT NOT NULL,
        worker_kind TEXT NOT NULL,
        instance_id TEXT NOT NULL,
        runtime TEXT NOT NULL,
        host TEXT NOT NULL,
        claim_id TEXT NOT NULL,
        fence_token INTEGER NOT NULL,
        selected_at TEXT NOT NULL,
        outcome TEXT NOT NULL,
        terminal_status TEXT,
        disposition TEXT,
        completed_at TEXT
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  registerInstance(inst: HandInstanceRegistration): void {
    this.db.query(`
      INSERT INTO hand_instances (instance_id, worker_kind, runtime, host, state)
      VALUES (?, ?, ?, ?, 'idle')
      ON CONFLICT(instance_id) DO UPDATE SET
        worker_kind = excluded.worker_kind,
        runtime = excluded.runtime,
        host = excluded.host
    `).run(inst.instanceId, inst.workerKind, inst.runtime, inst.host);
  }

  getInstance(instanceId: string): {
    instanceId: string;
    workerKind: string;
    runtime: string;
    host: string;
    state: HandInstanceState;
    claimId: string | null;
    fenceToken: number;
    resetAt: string | null;
  } | null {
    const row = this.db.query(`
      SELECT instance_id, worker_kind, runtime, host, state, claim_id, fence_token, reset_at
      FROM hand_instances WHERE instance_id = ?
    `).get(instanceId) as {
      instance_id: string;
      worker_kind: string;
      runtime: string;
      host: string;
      state: HandInstanceState;
      claim_id: string | null;
      fence_token: number;
      reset_at: string | null;
    } | null;
    if (!row) return null;
    return {
      instanceId: row.instance_id,
      workerKind: row.worker_kind,
      runtime: row.runtime,
      host: row.host,
      state: row.state,
      claimId: row.claim_id,
      fenceToken: row.fence_token,
      resetAt: row.reset_at,
    };
  }

  /** Atomically select and claim one eligible instance according to `dispatch.yaml` routing & mix policy. */
  claim(input: {
    readonly runId: string;
    readonly nodeId: string;
    readonly cell: DispatchCell;
    readonly policy: DispatchPolicy;
    readonly claudeDispatchKinds: readonly string[];
    readonly recentByKind?: Readonly<Record<string, number>>;
    readonly now?: Date;
  }): ClaimInstanceResult {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const allowedKinds = new Set(
      input.policy.handTurn?.workerKinds
        ?? input.policy.kinds.filter(k => k.status === 'active').map(k => k.id),
    );

    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Promote cooldown instances whose reset window has elapsed back to idle.
      this.db.query(`
        UPDATE hand_instances
        SET state = 'idle', reset_at = NULL
        WHERE state = 'cooldown' AND reset_at IS NOT NULL AND reset_at <= ?
      `).run(nowIso);

      const idleRows = this.db.query(`
        SELECT instance_id, worker_kind, runtime, host, fence_token
        FROM hand_instances
        WHERE state = 'idle'
        ORDER BY instance_id ASC
      `).all() as Array<{
        instance_id: string;
        worker_kind: string;
        runtime: string;
        host: string;
        fence_token: number;
      }>;

      const eligible = idleRows
        .filter(r => allowedKinds.has(r.worker_kind))
        .map(r => ({ seat: r.instance_id, kind: r.worker_kind, row: r }));

      const picked = pickWorkerByMix(
        input.cell,
        eligible.map(e => ({ seat: e.seat, kind: e.kind })),
        input.policy,
        input.claudeDispatchKinds,
        input.recentByKind ?? {},
        Date.now(),
        (kind: string) => { try { return (require('../resource-facts/llm-mix.js') as typeof import('../resource-facts/llm-mix.js')).liveKindFactor(kind); } catch { return 1; } },
      );

      if (picked.seat === null) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: picked.why, boundary: picked.to };
      }

      const chosen = eligible.find(e => e.seat === picked.seat);
      if (!chosen) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: `picked instance missing: ${picked.seat}` };
      }

      const claimId = `claim-${randomUUID().slice(0, 12)}`;
      const nextFence = chosen.row.fence_token + 1;
      const updated = this.db.query(`
        UPDATE hand_instances
        SET state = 'claimed',
            claim_id = ?,
            fence_token = ?,
            claimed_run_id = ?,
            claimed_node_id = ?,
            claimed_cell_id = ?,
            claimed_at = ?
        WHERE instance_id = ? AND state = 'idle' AND fence_token = ?
      `).run(claimId, nextFence, input.runId, input.nodeId, input.cell.id, nowIso, chosen.row.instance_id, chosen.row.fence_token);

      if (updated.changes !== 1) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: `concurrent claim contention on ${chosen.row.instance_id}` };
      }

      this.db.exec('COMMIT');
      return {
        ok: true,
        claim: {
          instanceId: chosen.row.instance_id,
          workerKind: chosen.row.worker_kind,
          runtime: chosen.row.runtime,
          host: chosen.row.host,
          tier: picked.tier,
          why: picked.why,
          claimId,
          fenceToken: nextFence,
          runId: input.runId,
          nodeId: input.nodeId,
          cellId: input.cell.id,
          claimedAt: nowIso,
        },
      };
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      return { ok: false, reason: `claim transaction failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }

  /** Verify at side-effect boundary that `(instanceId, claimId, fenceToken)` still holds the active claim. */
  verifyFence(instanceId: string, claimId: string, fenceToken: number): boolean {
    const row = this.db.query(`
      SELECT 1 AS ok FROM hand_instances
      WHERE instance_id = ? AND state = 'claimed' AND claim_id = ? AND fence_token = ?
    `).get(instanceId, claimId, fenceToken) as { ok: number } | null;
    return row?.ok === 1;
  }

  /** Record selection receipt and update instance state according to validated terminal (unknown/invalid keeps claim reserved fail-closed). */
  recordOutcome(input: {
    readonly claim: HandInstanceClaim;
    readonly outcome: string;
    readonly terminal?: HandTurnTerminal;
    readonly now?: Date;
  }): HandTurnSelectionReceipt {
    const nowIso = (input.now ?? new Date()).toISOString();
    const receiptId = `htr-${randomUUID().slice(0, 12)}`;
    const terminal = input.terminal;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (terminal) {
        if (terminal.failure?.class === 'usage_limit' && terminal.failure.resetAt) {
          this.db.query(`
            UPDATE hand_instances
            SET state = 'cooldown', reset_at = ?, claim_id = NULL, claimed_run_id = NULL, claimed_node_id = NULL, claimed_cell_id = NULL
            WHERE instance_id = ? AND claim_id = ? AND fence_token = ?
          `).run(terminal.failure.resetAt, input.claim.instanceId, input.claim.claimId, input.claim.fenceToken);
        } else if (terminal.disposition === 'broken') {
          this.db.query(`
            UPDATE hand_instances
            SET state = 'broken', claim_id = NULL, claimed_run_id = NULL, claimed_node_id = NULL, claimed_cell_id = NULL
            WHERE instance_id = ? AND claim_id = ? AND fence_token = ?
          `).run(input.claim.instanceId, input.claim.claimId, input.claim.fenceToken);
        } else {
          this.db.query(`
            UPDATE hand_instances
            SET state = 'idle', claim_id = NULL, claimed_run_id = NULL, claimed_node_id = NULL, claimed_cell_id = NULL
            WHERE instance_id = ? AND claim_id = ? AND fence_token = ?
          `).run(input.claim.instanceId, input.claim.claimId, input.claim.fenceToken);
        }
      }
      // When terminal is absent (unknown execution exception / invalid terminal), fail-closed: keep `state='claimed'` reserved.

      this.db.query(`
        INSERT INTO hand_turn_receipts (
          receipt_id, run_id, node_id, cell_id, tier, worker_kind, instance_id, runtime, host,
          claim_id, fence_token, selected_at, outcome, terminal_status, disposition, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        receiptId,
        input.claim.runId,
        input.claim.nodeId,
        input.claim.cellId,
        input.claim.tier,
        input.claim.workerKind,
        input.claim.instanceId,
        input.claim.runtime,
        input.claim.host,
        input.claim.claimId,
        input.claim.fenceToken,
        input.claim.claimedAt,
        input.outcome,
        terminal?.status ?? null,
        terminal?.disposition ?? null,
        nowIso,
      );
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
    return {
      receiptId,
      runId: input.claim.runId,
      nodeId: input.claim.nodeId,
      cellId: input.claim.cellId,
      tier: input.claim.tier,
      workerKind: input.claim.workerKind,
      instanceId: input.claim.instanceId,
      runtime: input.claim.runtime,
      host: input.claim.host,
      claimId: input.claim.claimId,
      fenceToken: input.claim.fenceToken,
      selectedAt: input.claim.claimedAt,
      outcome: input.outcome,
      terminalStatus: terminal?.status ?? null,
      disposition: terminal?.disposition ?? null,
      completedAt: nowIso,
    };
  }

  listReceipts(runId?: string): HandTurnSelectionReceipt[] {
    const rows = (runId
      ? this.db.query('SELECT * FROM hand_turn_receipts WHERE run_id = ? ORDER BY selected_at ASC').all(runId)
      : this.db.query('SELECT * FROM hand_turn_receipts ORDER BY selected_at ASC').all()) as Array<{
      receipt_id: string;
      run_id: string;
      node_id: string;
      cell_id: string;
      tier: DifficultyTier;
      worker_kind: string;
      instance_id: string;
      runtime: string;
      host: string;
      claim_id: string;
      fence_token: number;
      selected_at: string;
      outcome: string;
      terminal_status: string | null;
      disposition: string | null;
      completed_at: string | null;
    }>;
    return rows.map(r => ({
      receiptId: r.receipt_id,
      runId: r.run_id,
      nodeId: r.node_id,
      cellId: r.cell_id,
      tier: r.tier,
      workerKind: r.worker_kind,
      instanceId: r.instance_id,
      runtime: r.runtime,
      host: r.host,
      claimId: r.claim_id,
      fenceToken: r.fence_token,
      selectedAt: r.selected_at,
      outcome: r.outcome,
      terminalStatus: r.terminal_status,
      disposition: r.disposition,
      completedAt: r.completed_at,
    }));
  }
}

export interface DispatchHandTurnDeps {
  readonly policy: DispatchPolicy;
  readonly claudeDispatchKinds: readonly string[];
  readonly claimStore: HandInstanceClaimStore;
  /** Execute one turn on the atomically claimed instance (single call, no retry). */
  readonly execute: (claim: HandInstanceClaim, context: InProcessHandlerContext) => Promise<HandTurnTerminal>;
  readonly recentByKind?: () => Readonly<Record<string, number>>;
  readonly now?: () => Date;
}

function parseCellFromInput(input: unknown): DispatchCell | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = (input as Record<string, unknown>).cell ?? input;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : null;
  if (!id) return null;
  const paths = Array.isArray(obj.paths) ? obj.paths.filter((p): p is string => typeof p === 'string') : [];
  const dispatchKind = typeof obj.dispatchKind === 'string' && obj.dispatchKind.trim() ? obj.dispatchKind.trim() : undefined;
  const priorAttempts = typeof obj.priorAttempts === 'number' && Number.isInteger(obj.priorAttempts) ? obj.priorAttempts : undefined;
  const staleBase = typeof obj.staleBase === 'boolean' ? obj.staleBase : undefined;
  return {
    id,
    paths,
    ...(dispatchKind ? { dispatchKind } : {}),
    ...(priorAttempts !== undefined ? { priorAttempts } : {}),
    ...(staleBase !== undefined ? { staleBase } : {}),
  };
}

/**
 * Create the graph-runner `InProcessHandler` that connects `dispatch.yaml` → atomic instance claim →
 * `createHandTurnHandler` terminal mapping → persistent instance selection receipt.
 */
export function createDispatchHandTurnHandler(deps: DispatchHandTurnDeps): InProcessHandler {
  return async (context) => {
    const cell = parseCellFromInput(context.input);
    if (!cell) {
      return { ok: false, outcome: 'invalid', error: 'dispatch-hand-turn-missing-cell' };
    }
    const claimed = deps.claimStore.claim({
      runId: context.runId,
      nodeId: context.nodeId,
      cell,
      policy: deps.policy,
      claudeDispatchKinds: deps.claudeDispatchKinds,
      recentByKind: deps.recentByKind?.() ?? {},
      now: deps.now?.(),
    });
    if (!claimed.ok) {
      return {
        ok: false,
        outcome: 'unavailable',
        error: claimed.reason,
        evidence: {
          cellId: cell.id,
          ...(claimed.boundary ? { boundary: claimed.boundary } : {}),
        },
      };
    }
    const { claim } = claimed;
    if (!deps.claimStore.verifyFence(claim.instanceId, claim.claimId, claim.fenceToken)) {
      return { ok: false, outcome: 'invalid', error: 'hand-turn-fence-lost' };
    }

    // Delegate terminal validation & outcome routing to the canonical graph-runner hand-turn adapter.
    const inner = createHandTurnHandler(async (ctx) => {
      if (!deps.claimStore.verifyFence(claim.instanceId, claim.claimId, claim.fenceToken)) {
        throw new Error('hand-turn-fence-invalid-at-exec');
      }
      return deps.execute(claim, ctx);
    });
    const innerRes = await inner(context);
    const terminal = innerRes.ok ? (innerRes.result as HandTurnTerminal) : undefined;
    const receipt = deps.claimStore.recordOutcome({
      claim,
      outcome: innerRes.outcome,
      ...(terminal ? { terminal } : {}),
      now: deps.now?.(),
    });
    return {
      ...innerRes,
      result: {
        terminal: terminal ?? null,
        selection: receipt,
      },
      evidence: {
        receiptId: receipt.receiptId,
        instanceId: claim.instanceId,
        workerKind: claim.workerKind,
        runtime: claim.runtime,
        host: claim.host,
        tier: claim.tier,
        claimId: claim.claimId,
        fenceToken: claim.fenceToken,
      },
    };
  };
}

/** Register the dispatch-backed `hand.turn` handler under the name declared in `dispatch.yaml` (`hand_turn.handler`). */
export function registerDispatchHandTurn(
  base: InProcessHandlerRegistry,
  deps: DispatchHandTurnDeps,
): InProcessHandlerRegistry {
  const handlerName = deps.policy.handTurn?.handler ?? 'hand-turn';
  return {
    ...base,
    [handlerName]: createDispatchHandTurnHandler(deps),
  };
}
