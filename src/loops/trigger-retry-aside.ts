// RAIL-OLD-RETRY-STEPS-ASIDE (12-23 09:45): the rail started at 09:45 with the retry of a request from 08:37 («HQ only») instead of the
// newest one («HQ and 13 servers»). Due retries run before new requests, and nothing could take one back. HQ took the new build alone
// and 13 servers waited for another canary.
// Two rules, both on `retry-wait` rows only. A running row is never touched, and every step aside stays readable on its row.
import type { Database } from 'bun:sqlite';
import type { ConditionDecl } from './trigger-declaration.js';
import { recordChange } from './trigger-accountability.js';

type Row = { window: string; status: string; attempt: number; event_input: string | null };

function setAside(db: Database, graphId: string, row: Pick<Row, 'window' | 'attempt'>, why: string, at: string): boolean {
  return db.query(`UPDATE graph_trigger_fires SET status = 'stale-skipped', next_retry_at = NULL, error = ?, updated_at = ?
    WHERE graph_id = ? AND window = ? AND status = 'retry-wait' AND attempt = ?`).run(why, at, graphId, row.window, row.attempt).changes === 1;
}

/** Take back one waiting retry, with who and why. An unknown window is an error, and so is one that is not waiting (running, done). */
export function dropRetry(db: Database, graphId: string, window: string, by: string, why: string, now = new Date(), apply = true) {
  const row = db.query('SELECT window, status, attempt, event_input FROM graph_trigger_fires WHERE graph_id = ? AND window = ?').get(graphId, window) as Row | null;
  if (!row) throw new Error(`no window ${window} for ${graphId}`);
  if (row.status !== 'retry-wait') throw new Error(`window ${window} of ${graphId} is ${row.status}, only a waiting retry can be dropped`);
  if (!by.trim() || !why.trim()) throw new Error('Both --by and --why are required');
  const input = row.event_input ? JSON.parse(row.event_input) as Record<string, unknown> : null;
  if (!apply) return { graphId, window, dropped: false, attempt: row.attempt, input };
  const at = now.toISOString();
  db.transaction(() => {
    if (!setAside(db, graphId, row, `dropped by ${by}: ${why}`, at)) throw new Error(`window ${window} of ${graphId} started meanwhile, nothing dropped`);
    recordChange(db, graphId, { field: 'retry-dropped', value: window, by, why, at });
  }).immediate();
  return { graphId, window, dropped: true, attempt: row.attempt, input };
}

/** OLDER-ASK-DOES-NOT-REPLACE: close the waiting retries that ask for this commit on every host. A request for named hosts is no such ask and goes on. Returns how many were closed. */
export function closeNamedRetries(db: Database, graphId: string, sha: string, why: string, now = new Date()): number {
  const rows = db.query("SELECT window, status, attempt, event_input FROM graph_trigger_fires WHERE graph_id = ? AND status = 'retry-wait'").all(graphId) as Row[];
  const lost = (r: Row) => { const a = asks(r.event_input ? JSON.parse(r.event_input) as Record<string, unknown> : null); return a.sha === sha && !a.hosts; };
  return rows.filter(r => lost(r) && setAside(db, graphId, r, why, now.toISOString())).length;
}

/** What a request asks for: the hosts it names (null = every host) and the exact commit, if it names one. */
function asks(input: Record<string, unknown> | null) {
  const names = String(input?.hosts ?? '').trim().split(/\s+/u).filter(Boolean);
  return { hosts: !names.length || names.includes('all') ? null : new Set(names), sha: String(input?.expected_sha ?? '') };
}

function covers(newer: ReturnType<typeof asks>, older: ReturnType<typeof asks>): boolean {
  return newer.sha === older.sha && (!newer.hosts || (!!older.hosts && [...older.hosts].every(h => newer.hosts!.has(h))));
}

/** A waiting retry steps aside for a newer request that covers all its hosts: the one still pending (`pending`) or a later window that
 *  ran, runs or waits. A narrower request never displaces a wider one. Only for a trigger that forwards `hosts` and folds its requests. */
export function coveredRetriesStepAside(db: Database, graphId: string, cond: ConditionDecl | undefined, at: string,
  pending?: { key: string; fields: Record<string, unknown> }): string[] {
  if (!cond?.coalescePending || !('inputs' in cond.predicate) || !(cond.predicate.inputs as readonly string[] | undefined)?.includes('hosts')) return [];
  const rows = db.query(`SELECT window, status, attempt, event_input FROM graph_trigger_fires WHERE graph_id = ?
    AND status IN ('retry-wait', 'running', 'dispatched', 'done') AND window >= (SELECT MIN(window) FROM graph_trigger_fires WHERE graph_id = ? AND status = 'retry-wait')
    ORDER BY window`).all(graphId, graphId) as Row[];
  // A clock run carries no request: it says nothing about hosts, so it neither steps aside nor displaces.
  const requests = rows.filter(r => r.event_input).map(r => ({ ...r, asks: asks(JSON.parse(r.event_input!)) }));
  const aside: string[] = [];
  requests.forEach((row, i) => {
    if (row.status !== 'retry-wait') return;
    const later = requests.slice(i + 1).find(r => covers(r.asks, row.asks));
    const by = later ? `the request of ${later.window}` 
      // The same request again is folded into the waiting one, which keeps its attempt and its time.
      : pending && JSON.stringify(pending.fields) !== row.event_input && covers(asks(pending.fields), row.asks) ? `the pending request ${pending.key.split('#').pop()}` : '';
    if (by && setAside(db, graphId, row, `covered by ${by}, which names every host of this one`, at)) aside.push(row.window);
  });
  return aside;
}
