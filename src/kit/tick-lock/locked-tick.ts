// The tick report records completion. SQLite's writer lock is held for the entire
// tick, so a busy tick is skipped and process exit releases the lock automatically.
import { Database } from 'bun:sqlite';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';

export async function runLockedTick<T extends { at: string; error?: string }>(
  home: string,
  tick: () => Promise<T>,
  now = () => new Date(),
): Promise<T | { skipped: 'tick-running' }> {
  mkdirSync(home, { recursive: true });
  const db = new Database(join(home, 'tick-lock.sqlite'));
  try {
    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY') throw error;
      debug.log('loop.tick-lock', 'tick-running', { home });
      return { skipped: 'tick-running' };
    }

    const report = { ...await tick(), at: now().toISOString() };
    const path = join(home, 'last-tick.json');
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(report));
    renameSync(tmp, path);
    return report;
  } finally {
    db.close();
  }
}
