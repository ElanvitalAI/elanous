// A specific OP order may temporarily space green-command; autonomous HQ relief's allowlists stay unchanged.
import { Database } from 'bun:sqlite';
import { mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ProbeRead } from '../elan-ledger/verify.js';
import { loadHqReliefPolicy, readHqReliefState } from './hq.js';

const GRAPH = 'green-command';
const pathOf = (root: string) => join(root, 'loop-agents', 'guardian', 'measured-cpu-orders.db');
type Hold = { order_id: number; graph: string; at: number; until: number; gap: number; verified_at: number | null };

/** The observation must still name the workload; a stale or unknown cause cannot authorize a hold. */
export function actMeasuredCpu(root: string, now: number, order: number): { ok: boolean; line: string } {
  if (!Number.isSafeInteger(order) || order <= 0 || !Number.isFinite(now)) return { ok: false, line: 'Invalid order.' };
  const sample = readHqReliefState(root).origins;
  if (!sample || !Array.isArray(sample.rows) || !Number.isFinite(Date.parse(sample.at)) || Date.parse(sample.at) > now || !(Date.parse(sample.until) > now)
    || sample.rows[0]?.name !== `trigger ${GRAPH}` || !Number.isFinite(sample.rows[0].cpuSec) || sample.rows[0].cpuSec <= 0)
    return { ok: false, line: 'A fresh dominant green-command CPU measurement is unavailable.' };
  const policy = loadHqReliefPolicy();
  const gap = policy.steps.space.gapMin * 60_000, until = now + policy.relief.drainHoldMin * 60_000;
  const path = pathOf(root); mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    db.run('PRAGMA busy_timeout = 3000');
    db.run('CREATE TABLE IF NOT EXISTS holds (order_id INTEGER PRIMARY KEY, graph TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL, gap INTEGER NOT NULL, verified_at INTEGER)');
    db.query('INSERT OR IGNORE INTO holds VALUES (?, ?, ?, ?, ?, NULL)').run(order, GRAPH, now, until, gap);
    const row = db.query('SELECT * FROM holds WHERE order_id = ?').get(order) as Hold | null;
    if (!row || row.graph !== GRAPH || row.until <= now) return { ok: false, line: 'This order hold has expired.' };
    return { ok: true, line: `green-command spacing requested; order ${order}; next tick must verify.` };
  } finally { db.close(); }
}

/** Read only live rows; an unreadable or corrupt ledger throws, never reports verification. */
export function readMeasuredCpuHolds(root: string | undefined, now: number): readonly Hold[] {
  if (!root) return [];
  try { statSync(pathOf(root)); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const db = new Database(pathOf(root), { readonly: true });
  try { return db.query('SELECT * FROM holds WHERE at <= ? AND until > ?').all(now, now) as Hold[]; }
  finally { db.close(); }
}

/** The trigger registry calls this only after it actually deferred the named graph on a later tick. */
export function verifyMeasuredCpuHold(root: string, order: number, now: number): void {
  const db = new Database(pathOf(root), { readwrite: true });
  try { db.query('UPDATE holds SET verified_at = ? WHERE order_id = ? AND at < ? AND until > ? AND verified_at IS NULL').run(now, order, now, now); }
  finally { db.close(); }
}

/** `measured-cpu-hold:<order>=verified`, the act door's check: true once a later tick deferred the graph, false while none has (also after
 *  the hold ended), null for an order without a hold or a ledger that cannot be read. */
export function measuredCpuProbe(root: string): ProbeRead {
  return probe => {
    const order = probe.kind === 'measured-cpu-hold' ? /^([1-9]\d*)=verified$/u.exec(probe.arg)?.[1] : undefined;
    if (!order) return null;
    try {
      const db = new Database(pathOf(root), { readonly: true });
      try {
        const row = db.query('SELECT verified_at FROM holds WHERE order_id = ?').get(Number(order)) as Pick<Hold, 'verified_at'> | null;
        return row ? row.verified_at !== null : null;
      } finally { db.close(); }
    } catch { return null; }
  };
}
