import { Database, constants } from 'bun:sqlite';

/**
 * Read-only ledger open. A WAL ledger whose side files are gone (its last writer closed without PERSIST_WAL — an old
 * binary or a raw connection) refuses a read-only open with «unable to open database file»: one writable touch recreates
 * them (no row is written), then the read-only open is retried once.
 */
export function openLedgerReadOnly(path: string, busyTimeoutMs: number): Database {
  const open = (): Database => {
    const db = new Database(path, { readonly: true });
    try {
      db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyTimeoutMs))}`);
      db.query('PRAGMA schema_version').get();
      return db;
    } catch (error) { db.close(); throw error; }
  };
  try { return open(); }
  catch (error) {
    if (!(error instanceof Error) || !/unable to open database file/i.test(error.message)) throw error;
    try {
      const touch = new Database(path);
      try { try { touch.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 1); } catch { /* best effort */ } touch.query('PRAGMA schema_version').get(); }
      finally { touch.close(); }
    } catch { throw error; }
    return open();
  }
}
