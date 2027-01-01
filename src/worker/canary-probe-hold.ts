import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const path = (root: string) => join(root, 'canary-probe-holds.sqlite');
const key = (host: string) => host.slice(host.lastIndexOf('@') + 1).toLowerCase();

/** Independent leases: one finishing probe must not release another probe on the same server. */
export function holdCanaryProbe(root: string, host: string, until: number): () => void {
  const db = new Database(path(root), { create: true });
  const id = randomUUID();
  try {
    db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS holds (id TEXT PRIMARY KEY, host TEXT NOT NULL, until INTEGER NOT NULL)');
    db.query('INSERT INTO holds VALUES (?, ?, ?)').run(id, key(host), until);
  } finally { db.close(); }
  return () => {
    const current = new Database(path(root));
    try { current.exec('PRAGMA busy_timeout=5000'); current.query('DELETE FROM holds WHERE id=?').run(id); }
    finally { current.close(); }
  };
}

/** Read at each placement decision, not at the start of a long-lived dispatch pass. */
export function canaryProbeHeld(root: string, host: string, now = Date.now()): boolean {
  if (!existsSync(path(root))) return false;
  const db = new Database(path(root), { readonly: true });
  const name = key(host);
  // A short name is an alias for a qualified name, but two qualified names are distinct.
  // A stored short name also covers holds created by older versions of this code.
  try { return !!db.query(`SELECT 1 FROM holds WHERE until>? AND
    (host=? OR (instr(host, '.')=0 AND host=?) OR
     (instr(?, '.')=0 AND substr(host, 1, instr(host, '.')-1)=?)) LIMIT 1`)
    .get(now, name, name.split('.')[0]!, name, name); }
  finally { db.close(); }
}
