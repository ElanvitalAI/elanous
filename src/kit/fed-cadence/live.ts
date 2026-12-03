// kit/fed-cadence/live — read the msg ledger (read-only) for scoreCadence. Never writes, never throws past the caller's catch.
import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { defaultMsgStorePath } from '../../msg/msg-path.js';
import { readFedCadence, scoreCadence, type CadenceReport, type CadenceRow, type FedCadencePolicy } from './index.js';

/** Rows touching the cadence seats since `sinceMs` (structured fields only). */
export function readCadenceRows(policy: FedCadencePolicy, sinceMs: number, dbPath = defaultMsgStorePath()): CadenceRow[] {
  if (!existsSync(dbPath)) throw new Error(`msg ledger not found: ${dbPath}`);
  const db = new Database(dbPath, { readonly: true });
  try {
    const hasRefs = (db.query(`SELECT COUNT(*) AS n FROM pragma_table_info('msg_messages') WHERE name = 'refs_json'`).get() as { n: number }).n > 0;
    const seats = [...new Set([...policy.coordinators, policy.report.to, policy.cos.seat, policy.cos.to, policy.op.seat])];
    const marks = seats.map(() => '?').join(',');
    const rows = db.query(`SELECT id, sender, recipient, kind, body, created_at, ${hasRefs ? 'refs_json' : 'NULL'} AS refs_json FROM msg_messages
      WHERE created_at >= ? AND (sender IN (${marks}) OR recipient IN (${marks})) ORDER BY id`)
      .all(new Date(sinceMs).toISOString(), ...seats, ...seats) as Array<{ id: number; sender: string; recipient: string; kind: string | null; body: string; created_at: string; refs_json: string | null }>;
    return rows.flatMap(r => {
      const atMs = Date.parse(r.created_at);
      if (!Number.isFinite(atMs)) return [];
      let refs: string[] | undefined;
      try { const v = r.refs_json ? JSON.parse(r.refs_json) : null; if (Array.isArray(v)) refs = v.filter((x): x is string => typeof x === 'string'); } catch { /* refs stay absent */ }
      return [{ id: r.id, sender: r.sender, recipient: r.recipient, kind: r.kind, body: r.body, atMs, ...(refs ? { refs } : {}) }];
    });
  } finally { db.close(); }
}

/** The last `hours` of the live ledger, scored. */
export function liveCadence(hours: number, nowMs = Date.now(), dbPath?: string): { policy: FedCadencePolicy; report: CadenceReport } {
  const policy = readFedCadence();
  if (!policy) throw new Error('graphs/policies/fed-cadence.yaml missing or refused');
  const fromMs = nowMs - hours * 3_600_000;
  if (!dbPath && process.env.ELANOUS_HQ_ELN) throw new Error('remote hand: the federation msg ledger lives on HQ (msg goes through ELANOUS_HQ_ELN) — this host only holds a partial local copy; run on HQ or pass --db <path>');
  const rows = readCadenceRows(policy, fromMs - policy.reportEarlyMs, dbPath);
  return { policy, report: scoreCadence(policy, rows, fromMs, nowMs, nowMs) };
}
