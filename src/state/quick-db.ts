// Current world only. The room builder owns parsing, patch semantics and the byte
// cursor. SQLite serializes builders across processes and publishes just the
// unjudged world (no slot history). Always judge freshness at the caller's time.
import policy from '../../graphs/policies/resource-state-quick.yaml';
import { Database } from 'bun:sqlite';
import { statSync } from 'node:fs';
import { dirname } from 'node:path';
import { debug } from '../debug/log.js';
import { refuseProductionLedgerWriteInTest } from '../harness/ledger-write-guard.js';
import { readRoomLedgerView } from '../resource-ledger/room-view.js';
import { heldRowsPath } from '../resource-ledger/held-overlay.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { finishWorld, worldFoldFromJson, worldFoldToJson, type WorldFold } from '../resource-ledger/world-registry.js';

export const quickDbPath = (path: string) => path + policy.database_suffix;

function fileIdentity(path: string) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && [stat.dev, stat.ino, stat.size, stat.ctimeNs].join('/');
}

/** The ledger and its held measurements: either one changing makes the kept world old. */
function identity(path: string) {
  const ledger = fileIdentity(path);
  return ledger && `${ledger}+${fileIdentity(heldRowsPath(path)) ?? ''}`;
}

function currentFold(path: string): WorldFold {
  const build = () => readRoomLedgerView(path).worldFold;
  const key = identity(path);
  if (!key || refuseProductionLedgerWriteInTest(dirname(path), 'resource-state')) return build();
  let db: Database | undefined;
  let building = false;
  try {
    const store = db = new Database(quickDbPath(path));
    store.run(`PRAGMA busy_timeout = ${policy.builder_wait_ms}`);
    store.run('CREATE TABLE IF NOT EXISTS current_world (singleton INTEGER PRIMARY KEY, revision TEXT, snapshot TEXT)');
    const lookup = (revision: string) => {
      const row = store.query<{ snapshot: string }, [string]>('SELECT snapshot FROM current_world WHERE revision = ?').get(revision);
      if (!row) return;
      try { return worldFoldFromJson(JSON.parse(row.snapshot)); } catch { return; }
    };
    return lookup(key) ?? store.transaction(() => {
      const revision = identity(path);
      const ready = revision && lookup(revision);
      if (ready) return ready;
      building = true;
      const fold = build();
      building = false;
      // Never publish an old inode's fold under the new inode's revision.
      if (revision && identity(path) === revision) {
        store.run('INSERT OR REPLACE INTO current_world VALUES (1, ?, ?)', [revision, JSON.stringify(worldFoldToJson(fold))]);
      }
      return fold;
    }).immediate();
  } catch (error) {
    if (building) throw error;
    if (debug.enabled) debug.log('resource-ledger', 'quick-db-fallback', { reason: String(error) });
    // Read-only universe, busy or damaged cache. Ledger validation still applies.
    return build();
  } finally { db?.close(); }
}

export function currentWorld(now: Date, path = resourceLedgerPath()) {
  return finishWorld(currentFold(path), now);
}
