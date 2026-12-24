// Move-only daily JSONL rotation for ledgers whose writers all use this door.
// A SQLite transaction supplies a crash-released, cross-process filesystem lock; never steal a live lock by age.
import { Database } from 'bun:sqlite';
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Active file and all dated archives, oldest first. Missing directory is an empty ledger; other read failures throw. */
export function datedLedgerFiles(path: string): string[] {
  const dir = dirname(path);
  const base = basename(path);
  let names: string[];
  try { names = readdirSync(dir); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^${escaped}\\.(\\d{4}-\\d{2}-\\d{2})(?:\\.(\\d+))?$`);
  const archives = names.flatMap(name => {
    const match = pattern.exec(name);
    return match ? [{ name, day: match[1]!, generation: Number(match[2] ?? 0) }] : [];
  }).sort((a, b) => a.day.localeCompare(b.day) || a.generation - b.generation);
  return [...archives.map(a => join(dir, a.name)), ...(names.includes(base) ? [path] : [])];
}

/** Append whole pre-serialized lines, rotating an older active file without overwriting an archive. UTC dates. */
export function appendDatedLedger(path: string, text: string, now: Date = new Date()): void {
  if (!text) return;
  const day = now.toISOString().slice(0, 10);
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(`${path}.rotation.sqlite`, { create: true });
  try {
    db.exec('PRAGMA busy_timeout = 30000');
    db.exec('BEGIN IMMEDIATE');
    try {
      let modified: Date | undefined;
      try { modified = statSync(path).mtime; } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      if (modified) {
        const previousDay = modified.toISOString().slice(0, 10);
        if (previousDay < day) {
          let archive = `${path}.${previousDay}`;
          for (let n = 1; existsSync(archive); n++) archive = `${path}.${previousDay}.${n}`;
          renameSync(path, archive);
        }
      }
      appendFileSync(path, text);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally { db.close(); }
}
