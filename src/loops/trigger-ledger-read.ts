import type { Database } from 'bun:sqlite';
import { join } from 'node:path';
import type { FireRow, FireStatus, TriggerDecl, TriggerRow, TriggerStage } from './trigger-registry.js';

export function triggerRegistryPath(stateRoot: string): string { return join(stateRoot, 'graph-trigger-registry.db'); }

export function rowFrom(raw: Record<string, unknown>, db: Database): TriggerRow {
  const decl = JSON.parse(String(raw.decl_json)) as TriggerDecl;
  const last = db.query(`SELECT window, status, run_id, updated_at FROM graph_trigger_fires WHERE graph_id = ? ORDER BY window DESC LIMIT 1`)
    .get(decl.graphId) as { window: string; status: FireStatus; run_id: string | null; updated_at: string } | null;
  return { ...decl, stage: raw.stage as TriggerStage, shadowSuccesses: Number(raw.shadow_successes), declSha: String(raw.decl_sha),
    registeredAt: String(raw.registered_at), lastWindow: last?.window ?? null, lastStatus: last?.status ?? null,
    lastRunId: last?.run_id ?? null, lastAt: last?.updated_at ?? null };
}

export function listTriggers(db: Database): TriggerRow[] {
  return (db.query('SELECT * FROM graph_trigger_registry ORDER BY graph_id').all() as Record<string, unknown>[]).map(raw => rowFrom(raw, db));
}

export function fireFrom(r: Record<string, unknown>): FireRow {
  const cause = r.cause;
  return { ...(cause === 'predicate' || cause === 'max-wait' || cause === 'cron' ? { cause } : {}),
    graphId: String(r.graph_id), window: String(r.window), stage: r.stage as TriggerStage, status: r.status as FireStatus,
    attempt: Number(r.attempt), runId: (r.run_id as string | null) ?? null, dispatchedAt: (r.dispatched_at as string | null) ?? null,
    checkAt: (r.check_at as string | null) ?? null, nextRetryAt: (r.next_retry_at as string | null) ?? null,
    error: (r.error as string | null) ?? null, card: (r.card as string | null) ?? null, ...(typeof r.reason === 'string' ? { reason: r.reason } : {}) };
}

export function listFires(db: Database, graphId?: string, limit = 50): FireRow[] {
  const rows = (graphId
    ? db.query('SELECT * FROM graph_trigger_fires WHERE graph_id = ? ORDER BY window DESC LIMIT ?').all(graphId, limit)
    : db.query('SELECT * FROM graph_trigger_fires ORDER BY window DESC LIMIT ?').all(limit)) as Record<string, unknown>[];
  return rows.map(fireFrom);
}

/** Count recorded skips even if the corresponding fire was manually re-armed. */
export function memoSkipCounts(db: Database, since: string): Map<string, number> {
  const migrated = db.query("SELECT 1 FROM pragma_table_info('graph_trigger_fires') WHERE name = 'memo_skipped_at'").get();
  const recent = migrated ? 'memo_skipped_at >= ?' : "status = 'memo-skipped' AND updated_at >= ?";
  const rows = db.query<{ graph_id: string; n: number }, [string]>(`SELECT graph_id, count(*) AS n FROM graph_trigger_fires
    WHERE ${recent} GROUP BY graph_id`).all(since);
  return new Map(rows.map(row => [row.graph_id, row.n]));
}
