import { Database } from 'bun:sqlite';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import policy from '../../graphs/policies/browser-task-history.yaml';

export interface BrowserVisit { task: string; site: string; visitedAt: string }
export function taskName(value: string): string {
  const task = value.trim().normalize('NFC');
  if (!task) throw new Error('Provide a non-empty task.');
  return task;
}

/** Device-local, explicitly labelled visits. Never retain page contents or URL credentials/query/path. */
export function browserTaskHistory(root = getElanousConfigDir()) {
  const dir = join(root, 'browser-memory');
  const path = join(dir, 'visits.sqlite');
  function open() {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const db = new Database(path, { create: true });
    try {
      chmodSync(path, 0o600);
      db.exec('CREATE TABLE IF NOT EXISTS visits (task TEXT NOT NULL, site TEXT NOT NULL, visitedAt TEXT NOT NULL, PRIMARY KEY(task, site))');
      return db;
    } catch (error) { db.close(); throw error; }
  }
  return {
    remember(task: string, url: string) {
      const name = taskName(task);
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only web visits can be remembered.');
      const db = open();
      try {
        db.query('INSERT INTO visits VALUES (?, ?, ?) ON CONFLICT(task, site) DO UPDATE SET visitedAt = excluded.visitedAt')
          .run(name, parsed.origin, new Date().toISOString());
      } finally { db.close(); }
    },
    recall(task: string): BrowserVisit[] {
      const name = taskName(task).toLocaleLowerCase();
      if (!existsSync(path)) return [];
      const db = new Database(path, { readonly: true });
      try {
        // Literal substring matching also handles Korean task names and SQL wildcard characters.
        const limit = Number.isFinite(policy.recall_limit) ? Math.max(1, Math.min(100, Math.trunc(policy.recall_limit))) : 1;
        return (db.query('SELECT task, site, visitedAt FROM visits ORDER BY visitedAt DESC, task, site').all() as BrowserVisit[])
          .filter(row => row.task.toLocaleLowerCase().includes(name)).slice(0, limit);
      } finally { db.close(); }
    },
  };
}
