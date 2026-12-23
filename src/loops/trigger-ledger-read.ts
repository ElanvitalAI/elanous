import { effective } from './trigger-accountability.js';
import { Database } from 'bun:sqlite';
import { opsNumber, withOpsValues } from '../kit/ops-values/reader.js';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FireRow, FireStatus, TriggerDecl, TriggerRow, TriggerStage } from './trigger-registry.js';

export function triggerRegistryPath(stateRoot: string): string { return join(stateRoot, 'graph-trigger-registry.db'); }

export function rowFrom(raw: Record<string, unknown>, db: Database): TriggerRow {
  const decl = JSON.parse(String(raw.decl_json)) as TriggerDecl;
  // Resolve on each registry read so a ledger change takes effect without re-registration.
  if (decl.period && 'hoursKey' in decl.period) {
    // A missing overlay policy during a rail update must not stop unrelated triggers.
    let hours = decl.period.hours;
    try {
      const value = opsNumber(decl.period.hoursKey, dirname(db.filename));
      if (value >= 1 && 24 % value === 0) hours = value;
    } catch { /* keep the validated registration period */ }
    decl.cron = `0 */${hours} * * *`;
  } else if (decl.period) {
    const { file, minutes } = decl.period;
    const policy = withOpsValues(file, { period_min: minutes }, { stateRoot: dirname(db.filename) }) as { period_min: number };
    decl.cron = `*/${Math.min(59, Math.max(1, policy.period_min))} * * * *`;
  }
  const last = db.query(`SELECT window, status, run_id, updated_at FROM graph_trigger_fires WHERE graph_id = ? ORDER BY window DESC LIMIT 1`)
    .get(decl.graphId) as { window: string; status: FireStatus; run_id: string | null; updated_at: string } | null;
  return { ...decl, ...effective(db, decl), stage: raw.stage as TriggerStage, shadowSuccesses: Number(raw.shadow_successes), declSha: String(raw.decl_sha),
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

/** Read the firing ledger without creating or migrating it on an observation path. */
export function latestTriggerErrors(stateRoot: string, graphIds: readonly string[], through: string): Map<string, { error: string; at: string }> {
  const errors = new Map<string, { error: string; at: string }>();
  let db: Database | undefined;
  try {
    db = new Database(triggerRegistryPath(stateRoot), { readonly: true });
    const latest = db.query<{ error: string; at: string }, [string, string]>(`SELECT error, updated_at AS at FROM graph_trigger_fires
      WHERE graph_id = ? AND updated_at <= ? AND error IS NOT NULL AND error <> ''
        AND (status = 'exception' OR (status = 'retry-wait' AND error NOT LIKE 'deferred:%'))
      ORDER BY updated_at DESC, window DESC LIMIT 1`);
    for (const graphId of graphIds) {
      const row = latest.get(graphId, through);
      if (row) errors.set(graphId, row);
    }
  } catch { /* no readable trigger error evidence */ }
  finally { db?.close(); }
  return errors;
}

/** The triggers that only wait for a slot: refused one since (tick_waits) and their last run ended well. Graph → waiting since. Read-only,
 *  and anything unreadable is «not waiting», so a stopped loop is never hidden by a failed read. */
export function waitingTriggers(stateRoot: string, graphIds: readonly string[]): Map<string, string> {
  const waits = new Map<string, string>();
  let db: Database | undefined;
  try {
    db = new Database(triggerRegistryPath(stateRoot), { readonly: true });
    const since = db.query<{ since: string }, [string]>('SELECT since FROM tick_waits WHERE graph = ?');
    const last = db.query<{ status: string }, [string]>('SELECT status FROM graph_trigger_launches WHERE graph_id = ? ORDER BY started_at DESC LIMIT 1');
    for (const id of graphIds) {
      const row = since.get(id);
      if (row && last.get(id)?.status === 'done') waits.set(id, row.since);
    }
  } catch { return new Map(); }
  finally { db?.close(); }
  return waits;
}

/** Count recorded skips even if the corresponding fire was manually re-armed. */
export function memoSkipCounts(db: Database, since: string): Map<string, number> {
  const migrated = db.query("SELECT 1 FROM pragma_table_info('graph_trigger_fires') WHERE name = 'memo_skipped_at'").get();
  const recent = migrated ? 'memo_skipped_at >= ?' : "status = 'memo-skipped' AND updated_at >= ?";
  const rows = db.query<{ graph_id: string; n: number }, [string]>(`SELECT graph_id, count(*) AS n FROM graph_trigger_fires
    WHERE ${recent} GROUP BY graph_id`).all(since);
  return new Map(rows.map(row => [row.graph_id, row.n]));
}

/** TRIGGER-STEWARD-MULTILANE 2차: launches that overlap [since, now) — a SELECT only (the observation path never creates or migrates the
 *  launch table · absent table = null = unmeasured). */
export function launchesSince(db: Database, since: string): { graphId: string; startedAt: string; endedAt: string | null }[] | null {
  try {
    const rows = db.query('SELECT graph_id, started_at, ended_at FROM graph_trigger_launches WHERE ended_at IS NULL OR ended_at >= ?').all(since) as Record<string, unknown>[];
    return rows.map(r => ({ graphId: String(r.graph_id), startedAt: String(r.started_at), endedAt: (r.ended_at as string | null) ?? null }));
  } catch { return null; }
}

/** Windows no loop ran because every place was taken, since `since`. null = the registry could not be read. */
export function foldedWindows(stateRoot: string, since: string): { windows: number; loops: number; most: string } | null {
  if (!existsSync(triggerRegistryPath(stateRoot))) return null;
  try {
    const db = new Database(triggerRegistryPath(stateRoot), { readonly: true });
    try {
      const rows = db.query(`SELECT graph_id AS id, count(*) AS n FROM graph_trigger_fires WHERE window >= ? AND status = 'stale-skipped'
        AND error LIKE 'coalesced: cap-deferred%' GROUP BY graph_id ORDER BY n DESC, graph_id`).all(since) as { id: string; n: number }[];
      return { windows: rows.reduce((a, r) => a + r.n, 0), loops: rows.length, most: rows.slice(0, 3).map(r => `${r.id} ${r.n}`).join(', ') };
    } finally { db.close(); }
  } catch { return null; }
}
