import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isPidAlive } from '../../process/pid-liveness.js';

// Fleet CLI processes share the browser ledger. Keep the transaction short:
// the row, rather than the SQLite write lock, holds capacity during the visit.
export function openBrowserFleetBudget(dir: string) {
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, 'fleet-budget.sqlite'));
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS local_visits (
        id INTEGER PRIMARY KEY,
        pid INTEGER NOT NULL,
        memory_mb INTEGER NOT NULL
      );
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  const owners = db.query<{ pid: number }, []>('SELECT DISTINCT pid FROM local_visits');
  const clearOwner = db.query('DELETE FROM local_visits WHERE pid = ?');
  const total = db.query<{ mb: number }, []>('SELECT COALESCE(SUM(memory_mb), 0) AS mb FROM local_visits');
  const insert = db.query('INSERT INTO local_visits (pid, memory_mb) VALUES (?, ?)');
  const remove = db.query('DELETE FROM local_visits WHERE id = ?');
  const acquire = db.transaction((memory: () => number, budgetMb: number, visitMb: number) => {
    for (const { pid } of owners.all()) {
      if (!isPidAlive(pid)) clearOwner.run(pid);
    }
    const usedMb = memory();
    if (!Number.isFinite(usedMb) || usedMb < 0 || usedMb + total.get()!.mb + visitMb > budgetMb) return null;
    return insert.run(process.pid, visitMb).lastInsertRowid;
  });
  return {
    acquire: (memory: () => number, budgetMb: number, visitMb: number) => acquire.immediate(memory, budgetMb, visitMb),
    release: (id: number | bigint) => { remove.run(id); },
    close: () => db.close(),
  };
}
