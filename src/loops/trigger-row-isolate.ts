/**
 * TRIGGER-ROW-ISOLATE (대표 12-08 «tick 문제가 재발하지 않기 위한 장치» ① 예방 · 트리거별 격리) — one slow trigger cannot hold the
 * whole registry tick.
 *
 * S: every trigger's in-tick step (condition probes · goal checks · cards) runs in ONE process. 12-08 measured on the HQ registry:
 *    164 rows · 41 s in all · `idle-with-work-wake` alone 32.6 s (its fed-kpi probe walks the board and the facts ledger
 *    synchronously). A synchronous wait cannot be raced by a timer, so a slow row stretches every tick and every other trigger.
 * C: the slowest row of a tick that is over budget gets a strike; a row with `quarantine_after` strikes in a row is moved behind
 *    a process boundary — the full pass no longer runs it in-process, it starts a detached `eln loop trigger tick --only <id>`
 *    for it (one live child per trigger · stopped by exact PID ⊕ start time past `child_timeout_sec`). An isolated row whose
 *    child runs under budget `release_after` times in a row comes back in-process.
 * A: this module = policy (trigger-registry.yaml `row_isolate:`) ⊕ the isolation ledger (graph_trigger_isolation in the registry
 *    db) ⊕ the pure strike/release decisions. The tick (trigger-registry.ts) measures and calls it; the CLI supplies the spawner.
 *
 * 세 얼굴: 관측 = tick events `row-slow` · `row-isolated` · `row-isolate-launched` · `row-isolate-timeout` · `row-released` ⊕ the
 *          ledger rows (strikes · since · child pid) / 판단 근거 = `row_isolate:` numbers / 수복과 인계 = isolation is itself
 *          the recovery (the rest of the tick stays fast); a child past its cap is stopped and the next full pass starts a new one.
 */
import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface RowIsolatePolicy { budgetMs: number; quarantineAfter: number; releaseAfter: number; childTimeoutMs: number }

/** Pure: the trigger-registry pack text → its `row_isolate:` block. Throws on a missing or non-positive value. */
export function parseRowIsolatePolicy(text: string): RowIsolatePolicy {
  const block = ((parseYaml(text) ?? {}) as { row_isolate?: Record<string, unknown> }).row_isolate;
  if (!block || typeof block !== 'object') throw new Error('trigger-registry policy: row_isolate block is required');
  const n = (k: string): number => {
    const v = block[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`trigger-registry policy: row_isolate.${k} must be a positive number`);
    return v;
  };
  const count = (k: string): number => {
    const v = n(k);
    if (!Number.isInteger(v)) throw new Error(`trigger-registry policy: row_isolate.${k} must be a positive integer`);
    return v;
  };
  return { budgetMs: n('row_budget_sec') * 1000, quarantineAfter: count('quarantine_after'), releaseAfter: count('release_after'),
    childTimeoutMs: n('child_timeout_sec') * 1000 };
}

let cached: RowIsolatePolicy | undefined;
export function rowIsolatePolicy(): RowIsolatePolicy {
  return cached ??= parseRowIsolatePolicy(readFileSync(join(resolve(import.meta.dir, '../..'), 'graphs', 'policies', 'trigger-registry.yaml'), 'utf8'));
}

export interface IsolationRow {
  graphId: string; strikes: number; isolated: boolean; since: string | null; fastRuns: number;
  childPid: number | null; childStartedAt: string | null; lastMs: number | null; updatedAt: string;
}

export function ensureIsolationTable(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS graph_trigger_isolation (
    graph_id TEXT PRIMARY KEY, strikes INTEGER NOT NULL DEFAULT 0, isolated INTEGER NOT NULL DEFAULT 0, since TEXT,
    fast_runs INTEGER NOT NULL DEFAULT 0, child_pid INTEGER, child_started_at TEXT, last_ms INTEGER, updated_at TEXT NOT NULL)`);
}

const fromRow = (r: Record<string, unknown>): IsolationRow => ({ graphId: String(r.graph_id), strikes: Number(r.strikes), isolated: Number(r.isolated) === 1,
  since: (r.since as string | null) ?? null, fastRuns: Number(r.fast_runs), childPid: r.child_pid == null ? null : Number(r.child_pid),
  childStartedAt: (r.child_started_at as string | null) ?? null, lastMs: r.last_ms == null ? null : Number(r.last_ms), updatedAt: String(r.updated_at) });

export function readIsolation(db: Database): Map<string, IsolationRow> {
  ensureIsolationTable(db);
  return new Map((db.query('SELECT * FROM graph_trigger_isolation').all() as Record<string, unknown>[]).map(r => [String(r.graph_id), fromRow(r)]));
}

function upsert(db: Database, row: IsolationRow): void {
  db.query(`INSERT INTO graph_trigger_isolation (graph_id, strikes, isolated, since, fast_runs, child_pid, child_started_at, last_ms, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(graph_id) DO UPDATE SET strikes = excluded.strikes, isolated = excluded.isolated,
    since = excluded.since, fast_runs = excluded.fast_runs, child_pid = excluded.child_pid, child_started_at = excluded.child_started_at,
    last_ms = excluded.last_ms, updated_at = excluded.updated_at`)
    .run(row.graphId, row.strikes, row.isolated ? 1 : 0, row.since, row.fastRuns, row.childPid, row.childStartedAt, row.lastMs, row.updatedAt);
}

const blank = (graphId: string, at: string): IsolationRow => ({ graphId, strikes: 0, isolated: false, since: null, fastRuns: 0, childPid: null,
  childStartedAt: null, lastMs: null, updatedAt: at });

export type IsolateEvent = { graphId: string; event: 'row-slow' | 'row-isolated' | 'row-released'; detail: string };

/**
 * After an in-process full pass: the slowest row over budget gets a strike (one per tick — while a synchronous wait blocks the
 * loop every concurrent row's wall time grows, the slowest is the one holding it); every other in-process row clears its strikes.
 * `quarantine_after` strikes in a row → isolated.
 */
export function recordInProcessDurations(db: Database, durations: ReadonlyMap<string, number>, policy: RowIsolatePolicy, at: string): IsolateEvent[] {
  const ledger = readIsolation(db);
  const events: IsolateEvent[] = [];
  let worst: [string, number] | null = null;
  for (const [id, ms] of durations) if (ms > policy.budgetMs && (!worst || ms > worst[1])) worst = [id, ms];
  db.transaction(() => {
    for (const [id, ms] of durations) {
      const cur = ledger.get(id) ?? blank(id, at);
      if (cur.isolated) continue;
      if (worst && worst[0] === id) {
        const strikes = cur.strikes + 1;
        const isolated = strikes >= policy.quarantineAfter;
        upsert(db, { ...cur, strikes, isolated, since: isolated ? at : null, fastRuns: 0, lastMs: ms, updatedAt: at });
        events.push({ graphId: id, event: isolated ? 'row-isolated' : 'row-slow',
          detail: `${Math.round(ms / 1000)}s > budget ${policy.budgetMs / 1000}s · strike ${strikes}/${policy.quarantineAfter}${isolated ? ' → own process (--only) from the next full pass' : ''}` });
      } else if (cur.strikes) upsert(db, { ...cur, strikes: 0, lastMs: ms, updatedAt: at });
    }
  }).immediate();
  return events;
}

/** The isolated row's own `--only` pass reports its duration: under budget `release_after` times in a row → back in-process. */
export function recordIsolatedRun(db: Database, graphId: string, ms: number, policy: RowIsolatePolicy, at: string): IsolateEvent | null {
  const cur = readIsolation(db).get(graphId);
  if (!cur?.isolated) return null;
  const fastRuns = Number.isFinite(ms) && ms <= policy.budgetMs ? cur.fastRuns + 1 : 0;
  const release = fastRuns >= policy.releaseAfter;
  // On release the child record stays (this IS the child, still running): the full pass waits for it to be gone.
  upsert(db, release ? { ...blank(graphId, at), lastMs: Number.isFinite(ms) ? ms : null, childPid: cur.childPid, childStartedAt: cur.childStartedAt } : { ...cur, fastRuns, lastMs: Number.isFinite(ms) ? ms : null, updatedAt: at });
  return release ? { graphId, event: 'row-released', detail: `${fastRuns} own-process runs under ${policy.budgetMs / 1000}s → back in the full pass` } : null;
}

export function recordChild(db: Database, graphId: string, pid: number | null, startedAt: string | null, at: string, opts: { resetFastRuns?: boolean } = {}): void {
  const cur = readIsolation(db).get(graphId) ?? blank(graphId, at);
  upsert(db, { ...cur, childPid: pid, childStartedAt: startedAt, updatedAt: at, ...(opts.resetFastRuns ? { fastRuns: 0 } : {}) });
}
