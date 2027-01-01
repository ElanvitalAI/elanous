// OPS-VALUES-LEDGER-DOORS — the ledger: operating values, audit events and phase signatures in the nexus world ledger file ({stateRoot}/nexus/world.db · the same sqlite the
// GUARDIAN/OP/대표 desired rows live in). ops_values = the current value per key · ops_value_events = every set / unset / rejected write
// (who · why · until · previous value) — the audit trail. rev = the event seq of the last set/unset (monotonic across all keys).
// Own tables (CREATE IF NOT EXISTS) — the world store's own migration (user_version) is untouched.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { signDesiredWrite, verifyDesiredWriter } from '../../nexus/world/guard.js';
import { worldDbPath } from '../../nexus/world/store.js';
import type { OpsValue, OpsValueRow } from './index.js';

export const opsLedgerPath = worldDbPath;

/** Resolve the only permitted phase key from the same cap policy as decideSet.
 * Keep phase dependencies off the ordinary throughput reader path. */
export function phaseHandBudgetKey(): string {
  const { livePhasePolicy } = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
  const cap = livePhasePolicy().budgetCaps.find(c => c.key === 'hands_usd_day');
  if (!cap) throw new Error('missing hands_usd_day cap');
  return basename(cap.file) + '#' + cap.path.join('.');
}

export interface OpsEventRow {
  readonly seq: number;
  readonly key: string;
  readonly type: 'set' | 'unset' | 'rejected';
  readonly value: OpsValue | null;
  readonly prev: OpsValue | null;
  readonly by: string;
  readonly why: string;
  readonly until: string | null;
  readonly error: string | null;
  readonly at: string;
  /** OPS-VALUE-AUDIT-WHY (대표 12-21 02:0x «수정할 때 이유 같은 것도 로그로 남아야»): the effective value before → after the write
   *  (the YAML default when no ledger row) · the crown / decision id the reason cites · null on rows written before this column. */
  readonly before: OpsValue | null;
  readonly after: OpsValue | null;
  readonly ref: string | null;
}

/** The audit fields a write carries beside by · why · until. */
/** The column `ends` holds the row's own number, below zero when its writer said it may end. Any other number was left there by an earlier write of the key (an
 *  older program does not know the column): such a row, and an empty column, ends at its time. */
const endsOf = (rev: number, ends: number | null | undefined): { ends?: boolean } => ends === rev ? { ends: false } : ends === -rev ? { ends: true } : {};
export interface OpsAuditMeta { readonly before?: OpsValue | null; readonly after?: OpsValue | null; readonly ref?: string | null; readonly previous?: OpsValueRow | null; readonly ends?: boolean }

const WAL_RETRIES = 40;   // not-policy: 40 × 25 ms = 1 s for a racing opener to finish its own WAL switch
const WAL_RETRY_MS = 25;  // not-policy: see WAL_RETRIES

function migrate(db: Database): void {
  db.run('PRAGMA busy_timeout = 3000;');
  // switching a fresh file to WAL takes an exclusive lock that the busy handler does not wait for — a second process opening the
  // same fresh ledger gets «database is locked»: retry briefly; the mode is a speed choice, never a reason to fail a write
  for (let attempt = 0; ; attempt++) {
    try { db.run('PRAGMA journal_mode = WAL;'); break; }
    catch (e) { if (!/locked|busy/iu.test(String(e)) || attempt >= WAL_RETRIES) break; Bun.sleepSync(WAL_RETRY_MS); }
  }
  // the only migration: create the tables, idempotent, under one BEGIN IMMEDIATE (two processes opening a fresh ledger serialise)
  db.transaction(() => {
  db.run(`CREATE TABLE IF NOT EXISTS ops_values (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL, written_by TEXT NOT NULL, why TEXT NOT NULL, until TEXT, set_at TEXT NOT NULL)`);
  db.run(`CREATE TABLE IF NOT EXISTS ops_value_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('set', 'unset', 'rejected')),
    value TEXT, prev TEXT, written_by TEXT NOT NULL, why TEXT NOT NULL, until TEXT, error TEXT, at TEXT NOT NULL)`);
  db.run('CREATE TABLE IF NOT EXISTS ops_phase_signatures (rev INTEGER PRIMARY KEY, signature TEXT NOT NULL)');
  // OPS-VALUE-AUDIT-WHY: before · after · ref columns (additive · nullable — an older writer's INSERT still works)
  const cols = new Set((db.query('PRAGMA table_info(ops_value_events)').all() as { name: string }[]).map(c => c.name));
  for (const c of ['before', 'after', 'ref', 'signed']) if (!cols.has(c)) db.run(`ALTER TABLE ops_value_events ADD COLUMN ${c} TEXT`);
  const valueCols = new Set((db.query('PRAGMA table_info(ops_values)').all() as { name: string }[]).map(c => c.name));
  if (!valueCols.has('previous')) db.run('ALTER TABLE ops_values ADD COLUMN previous TEXT');
  if (!valueCols.has('ends')) db.run('ALTER TABLE ops_values ADD COLUMN ends INTEGER');
  }).immediate();
}

const j = (v: unknown): string | null => v === null || v === undefined ? null : JSON.stringify(v);
const pj = (s: string | null): OpsValue | null => { if (s === null) return null; try { return JSON.parse(s) as OpsValue; } catch { return null; } };

export class OpsValueStore {
  private constructor(private readonly db: Database, private readonly stateRoot: string) {}

  /** Open (create) the ledger tables. `readonly` = never create the file (a reader on a host without a ledger). */
  static open(stateRoot: string, opts: { readonly?: boolean } = {}): OpsValueStore | null {
    const path = opsLedgerPath(stateRoot);
    if (opts.readonly) {
      // a reader never writes the world ledger: no file / no tables yet = no ledger (the cache or the YAML default answers)
      if (!existsSync(path)) return null;
      const db = new Database(path, { readonly: true });
      db.run('PRAGMA busy_timeout = 3000;');
      const has = db.query(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('ops_values', 'ops_value_events')`).get() as { n: number };
      if (has.n < 2) { db.close(); return null; }
      return new OpsValueStore(db, stateRoot);
    }
    mkdirSync(dirname(path), { recursive: true });
    const db = new Database(path, { create: true });
    migrate(db);
    return new OpsValueStore(db, stateRoot);
  }

  close(): void { this.db.close(); }

  /** Validation ⊕ write under one BEGIN IMMEDIATE (r1 must 4): two writers never both pass against the same old snapshot. */
  atomic<T>(fn: () => T): T { return this.db.transaction(fn).immediate(); }

  /** The ledger revision (0 = no write yet). */
  rev(): number {
    const r = this.db.query(`SELECT MAX(seq) AS s FROM ops_value_events WHERE type IN ('set', 'unset')`).get() as { s: number | null } | null;
    return r?.s ?? 0;
  }

  current(): OpsValueRow[] {
    // A read-only host may still have the original two-table schema.
    const hasSignatures = this.db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ops_phase_signatures'").get();
    const sql = hasSignatures
      ? 'SELECT v.*, s.signature FROM ops_values v LEFT JOIN ops_phase_signatures s USING (rev) ORDER BY v.key'
      : 'SELECT *, NULL AS signature FROM ops_values ORDER BY key';
    const currentRows = (() => {
      const rows = this.db.query('SELECT * FROM ops_values ORDER BY key').all() as { key: string; value: string; rev: number; written_by: string; why: string; until: string | null; set_at: string; previous?: string | null; ends?: number | null }[];
      return rows.map(r => ({ key: r.key, value: pj(r.value) as OpsValue, rev: r.rev, by: r.written_by, why: r.why, until: r.until, setAt: r.set_at, ...(r.previous ? { previous: JSON.parse(r.previous) as OpsValueRow } : {}), ...endsOf(r.rev, r.ends) }));
    })();
    const previousByRev = new Map(currentRows.map(r => [r.rev, r.previous])), ends = new Map(currentRows.map(r => [r.rev, r.ends]));
    const rows = this.db.query(sql).all() as {
      key: string; value: string; rev: number; written_by: string; why: string; until: string | null; set_at: string; signature: string | null;
    }[];
    const result: OpsValueRow[] = [];
    for (const r of rows) {
      const row = { key: r.key, value: pj(r.value) as OpsValue, rev: r.rev, by: r.written_by, why: r.why, until: r.until, setAt: r.set_at, ...(!r.signature && previousByRev.get(r.rev) ? { previous: previousByRev.get(r.rev) } : {}), ...(ends.get(r.rev) === undefined ? {} : { ends: ends.get(r.rev)! }) };
      if (!r.signature) { result.push(row); continue; }
      try {
        if (row.key !== phaseHandBudgetKey()) continue;
        verifyDesiredWriter(this.stateRoot, { by: row.by, signature: r.signature }, row);
        const previous = previousByRev.get(r.rev);
        result.push({ ...row, ...(previous ? { previous } : {}), signature: r.signature });
      } catch { /* Invalid signature or missing key: never promote a deferred value. */ }
    }
    return result;
  }

  /** Bind the signature to the allocated event revision. A missing writer key rolls back the nested write. */
  setPhaseBudget(key: string, value: number, by: string, why: string, until: string | null, setAt: string): number {
    return this.db.transaction(() => {
      if (key !== phaseHandBudgetKey()) throw new Error('unexpected phase budget key');
      const rev = this.set(key, value, by, why, until, setAt);
      const signature = signDesiredWrite(this.stateRoot, by, { key, value, rev, by, why, until, setAt });
      this.db.query('INSERT INTO ops_phase_signatures (rev, signature) VALUES (?, ?)').run(rev, signature);
      return rev;
    })();
  }

  get(key: string): OpsValueRow | null { return this.current().find(r => r.key === key) ?? null; }

  /** One audited write. Returns the new rev. */
  set(key: string, value: OpsValue, by: string, why: string, until: string | null, at: string, meta: OpsAuditMeta = {}): number {
    return this.db.transaction(() => {
      const prev = this.get(key);
      this.db.query('INSERT INTO ops_value_events (key, type, value, prev, written_by, why, until, at, before, after, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(key, 'set', j(value), j(prev?.value ?? null), by, why, until, at, j(meta.before !== undefined ? meta.before : prev?.value ?? null), j(meta.after ?? value), meta.ref ?? null);
      const seq = (this.db.query('SELECT last_insert_rowid() AS s').get() as { s: number }).s;
      this.db.query('INSERT INTO ops_values (key, value, rev, written_by, why, until, set_at, previous, ends) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, rev = excluded.rev, written_by = excluded.written_by, why = excluded.why, until = excluded.until, set_at = excluded.set_at, previous = excluded.previous, ends = excluded.ends')
        .run(key, j(value)!, seq, by, why, until, at, j(meta.previous), meta.ends ? -seq : seq);
      return seq;
    })();
  }

  /** Back to the YAML default (the row goes · the event stays). Returns the new rev, or null when the key had no ledger value. */
  unset(key: string, by: string, why: string, at: string, meta: OpsAuditMeta = {}): number | null {
    return this.db.transaction(() => {
      const prev = this.get(key);
      if (!prev) return null;
      this.db.query('INSERT INTO ops_value_events (key, type, value, prev, written_by, why, until, at, before, after, ref) VALUES (?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, ?)')
        .run(key, 'unset', j(prev.value), by, why, at, j(meta.before !== undefined ? meta.before : prev.value), j(meta.after ?? null), meta.ref ?? null);
      const seq = (this.db.query('SELECT last_insert_rowid() AS s').get() as { s: number }).s;
      this.db.query('DELETE FROM ops_values WHERE key = ?').run(key);
      return seq;
    })();
  }

  /** A refused write is an audit row too (who tried what · why refused). */
  reject(key: string, value: unknown, by: string, why: string, error: string, at: string, meta: OpsAuditMeta = {}): void {
    this.db.query('INSERT INTO ops_value_events (key, type, value, prev, written_by, why, until, error, at, ref) VALUES (?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?)')
      .run(key, 'rejected', j(value), by, why, error, at, meta.ref ?? null);
  }

  history(key?: string, limit = 50): OpsEventRow[] {
    const q = key ? this.db.query('SELECT * FROM ops_value_events WHERE key = ? ORDER BY seq DESC LIMIT ?') : this.db.query('SELECT * FROM ops_value_events ORDER BY seq DESC LIMIT ?');
    const rows = (key ? q.all(key, limit) : q.all(limit)) as { seq: number; key: string; type: OpsEventRow['type']; value: string | null; prev: string | null; written_by: string; why: string; until: string | null; error: string | null; at: string; before?: string | null; after?: string | null; ref?: string | null }[];
    return rows.map(r => ({ seq: r.seq, key: r.key, type: r.type, value: pj(r.value), prev: pj(r.prev), by: r.written_by, why: r.why, until: r.until, error: r.error, at: r.at,
      before: pj(r.before ?? null), after: pj(r.after ?? null), ref: r.ref ?? null }));
  }
}
