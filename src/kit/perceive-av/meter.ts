import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** One ledger for ALL applications/providers. Pending/uncertain calls retain their entire hold across restarts. */
export class PerceptionMeter {
  readonly db: Database;
  constructor(stateRoot: string) {
    mkdirSync(stateRoot, { recursive: true });
    this.db = new Database(join(stateRoot, 'multimodal-perception.sqlite'), { create: true });
    this.db.exec(`PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY, month TEXT NOT NULL, provider TEXT NOT NULL, state TEXT NOT NULL,
      held REAL NOT NULL, cost REAL, input_tokens INTEGER, output_tokens INTEGER,
      cost_basis TEXT NOT NULL DEFAULT 'upper_bound', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  }
  reserve(provider: string, cap: number, held: number): string | undefined {
    const month = new Date().toISOString().slice(0, 7), id = crypto.randomUUID();
    return this.db.transaction(() => {
      const row = this.db.query(`SELECT COALESCE(SUM(CASE WHEN state='settled' THEN cost ELSE held END),0) AS used
        FROM calls WHERE month=? OR state!='settled'`).get(month) as { used: number };
      if (!Number.isFinite(cap) || !Number.isFinite(held) || held <= 0 || row.used + held > cap) return undefined;
      this.db.query('INSERT INTO calls(id,month,provider,state,held) VALUES(?,?,?,?,?)').run(id, month, provider, 'reserved', held);
      return id;
    }).immediate();
  }
  settle(id: string, input: number, output: number, cost: number) {
    if (![input, output, cost].every(v => Number.isFinite(v) && v >= 0)) throw Error('usage unavailable');
    this.db.query("UPDATE calls SET state='settled',cost=?,input_tokens=?,output_tokens=?,month=? WHERE id=?").run(cost, input, output, new Date().toISOString().slice(0, 7), id);
  }
  close() { this.db.close(); }
}
