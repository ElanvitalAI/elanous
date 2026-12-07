import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Cross-tick, cross-process reservation. A cell and a hand may each have only one live pull. */
export function reserveOpPulls(path: string, entries: readonly { seat: string; cell: string }[], now: number): Array<{ seat: string; cell: string }> {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    db.exec('CREATE TABLE IF NOT EXISTS pulls (cell TEXT PRIMARY KEY, seat TEXT NOT NULL UNIQUE, at INTEGER NOT NULL)');
    return db.transaction(() => {
      // A 30-minute wake tick must not immediately renew the same invitation.
      db.query('DELETE FROM pulls WHERE at <= ?').run(now - 60 * 60_000);
      const accepted: Array<{ seat: string; cell: string }> = [];
      const put = db.query('INSERT OR IGNORE INTO pulls(cell, seat, at) VALUES (?, ?, ?)');
      for (const entry of entries) {
        const seat = entry.seat.toUpperCase();
        if (put.run(entry.cell, seat, now).changes) accepted.push({ seat, cell: entry.cell });
      }
      return accepted;
    }).immediate();
  } finally { db.close(); }
}
