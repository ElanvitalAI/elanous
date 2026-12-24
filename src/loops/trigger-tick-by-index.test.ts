import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capDeferredSinceLastStart, listLaunches, oldestCapDeferredWindows, recentReservedStarts } from './trigger-launch.js';
import { listDueRetryWait, openTriggerRegistry } from './trigger-registry.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('a tick asks for open fires and last launches by index, with the answers of the whole-history reading (TRIGGER-TICK-BY-INDEX)', () => {
  const root = mkdtempSync(join(tmpdir(), 'tick-by-index-')); dirs.push(root);
  const db = openTriggerRegistry(root);
  try {
    listLaunches(db); // makes the launch table
    const w = (n: number) => new Date(Date.UTC(2026, 11, 24, 0, n)).toISOString();
    const fire = db.query("INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, error, updated_at) VALUES (?, ?, 'live', ?, 1, ?, ?)");
    const launch = db.query("INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, input_json) VALUES (?, ?, ?, 1, ?, 'g', ?, 60, 'done', '{}')");
    const waits = 'deferred: run_concurrency.max reached', folded = 'coalesced: cap-deferred into a newer window';
    const history: [string, number, string, string | null][] = [
      ['a', 1, 'stale-skipped', folded], ['a', 2, 'done', null], ['a', 3, 'stale-skipped', folded], ['a', 4, 'retry-wait', waits], // launched at 2: 3 is the oldest since
      ['b', 1, 'stale-skipped', folded], ['b', 2, 'retry-wait', waits], // never launched
      ['c', 1, 'stale-skipped', folded], ['c', 5, 'done', null], // launched after its last wait
      ['d', 1, 'retry-wait', 'exit 1'], ['d', 2, 'stale-skipped', 'a newer request covers it'], // not refused by the cap
    ];
    for (const [g, n, status, error] of history) fire.run(g, w(n), status, error, w(n));
    for (const [g, n] of [['a', 2], ['a', 1], ['c', 5]] as const) launch.run(`${g}${n}`, g, w(n), `${g}${n}`, w(n));
    // the query before 12-24, kept as the measure
    const legacy = new Map((db.query(`SELECT f.graph_id, MIN(f.window) AS w FROM graph_trigger_fires f LEFT JOIN (SELECT graph_id, MAX(window) AS lw FROM graph_trigger_launches GROUP BY graph_id) l ON l.graph_id = f.graph_id
      WHERE f.window > COALESCE(l.lw, '') AND ((f.status = 'retry-wait' AND f.error LIKE 'deferred: run_concurrency%') OR (f.status = 'stale-skipped' AND f.error LIKE 'coalesced: cap-deferred%'))
      GROUP BY f.graph_id`).all() as { graph_id: string; w: string }[]).map(r => [r.graph_id, r.w]));
    expect([...oldestCapDeferredWindows(db)]).toEqual([...legacy]);
    expect([...legacy]).toEqual([['a', w(3)], ['b', w(1)]]);
    expect(['a', 'b', 'c', 'd'].map(g => capDeferredSinceLastStart(db, g))).toEqual([2, 2, 0, 0]);
    expect(listDueRetryWait(db)).toEqual([]); // no such trigger is registered

    const plan = (sql: string, ...args: string[]) => (db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map(r => r.detail).join(' | ');
    expect(plan("SELECT * FROM graph_trigger_fires WHERE graph_id = ? AND status IN ('running', 'dispatched', 'retry-wait')", 'a')).toContain('graph_trigger_fires_status (graph_id=? AND status=?)');
    expect(plan('SELECT MAX(window) FROM graph_trigger_launches WHERE graph_id = ?', 'a')).toContain('COVERING INDEX graph_trigger_launches_window');
    expect(plan('SELECT COUNT(*) FROM graph_trigger_launches WHERE started_at > ?', w(0))).toContain('SEARCH');
    expect(plan('SELECT graph_id, COUNT(*) AS n FROM graph_trigger_launches WHERE started_at > ? AND attempt <= 1 GROUP BY +graph_id', w(0))).toContain('graph_trigger_launches_started (started_at>?)');
    expect(recentReservedStarts(db, Date.parse(w(6)), 300, new Set(['a', 'c']))).toBe(2); // since minute 1, exclusive: a at 2, c at 5
    expect(plan('SELECT * FROM graph_trigger_launches ORDER BY started_at DESC LIMIT 200')).toContain('graph_trigger_launches_started');
  } finally { db.close(); }
});
