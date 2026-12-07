import type { Database } from 'bun:sqlite';

const DEFAULT_SETTINGS = '{"appApprovalRequired":false}';

// Keep historical quota data while callers still accept provisioned quotas.
// Market orgs have historically accepted arbitrary status strings.
const COLUMNS = `(
  id TEXT PRIMARY KEY NOT NULL,
  slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'enterprise-trial',
  trial_ends_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  settings_json TEXT NOT NULL DEFAULT '${DEFAULT_SETTINGS}',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  quota_bytes INTEGER
)`;

const CREATE_ORGS = `CREATE TABLE orgs ${COLUMNS}`;
const KNOWN_COLUMNS = new Set([
  'id', 'org_id', 'slug', 'display_name', 'name', 'plan', 'plan_id', 'trial_ends_at',
  'status', 'settings_json', 'created_by', 'created_at', 'updated_at', 'quota_bytes',
]);

function tableSql(db: Database): string | undefined {
  return db.query<{ sql: string }, []>(
    "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'orgs'",
  ).get()?.sql;
}

function isCanonical(sql: string | undefined): boolean {
  return sql === CREATE_ORGS || sql === `CREATE TABLE "orgs" ${COLUMNS}`;
}

function rebuildOrgs(db: Database): void {
  const columns = new Set(db.query<{ name: string }, []>('PRAGMA table_xinfo(orgs)').all().map(row => row.name));
  if ([...columns].some(column => !KNOWN_COLUMNS.has(column))) {
    throw new Error('Cannot migrate orgs with unrecognized columns');
  }

  const id = columns.has('id') ? 'id' : 'org_id';
  const name = columns.has('display_name') ? 'display_name' : 'name';
  const createdAt = columns.has('created_at') ? 'created_at' : "''";
  const value = (column: string, fallback: string) => columns.has(column) ? column : fallback;
  const schemaObjects = db.query<{ sql: string }, []>(`
    SELECT sql FROM sqlite_schema
    WHERE tbl_name = 'orgs' AND type IN ('index', 'trigger') AND sql IS NOT NULL
  `).all();

  db.exec(`
    CREATE TABLE orgs_migration ${COLUMNS};
    INSERT INTO orgs_migration (
      id, slug, display_name, plan, trial_ends_at, status, settings_json,
      created_by, created_at, updated_at, quota_bytes
    )
    SELECT ${id}, ${value('slug', id)}, ${name}, ${value('plan', value('plan_id', "'enterprise-trial'"))},
      ${value('trial_ends_at', 'NULL')}, ${value('status', "'active'")},
      ${value('settings_json', `'${DEFAULT_SETTINGS}'`)}, ${value('created_by', "''")},
      ${createdAt}, ${value('updated_at', createdAt)}, ${value('quota_bytes', 'NULL')}
    FROM orgs;
    DROP TABLE orgs;
    ALTER TABLE orgs_migration RENAME TO orgs;
  `);
  for (const { sql } of schemaObjects) db.exec(sql);
}

/** Normalize the orgs table atomically, keeping existing org IDs and metadata. */
export function ensureOrgsSchema(db: Database): void {
  if (isCanonical(tableSql(db))) return;

  // SQLite requires foreign keys to be disabled outside the transaction for a
  // parent-table rebuild. Otherwise DROP TABLE can cascade into memberships.
  const foreignKeys = db.query<{ foreign_keys: number }, []>('PRAGMA foreign_keys');
  const restoreForeignKeys = foreignKeys.get()?.foreign_keys === 1 && !db.inTransaction;
  if (restoreForeignKeys) db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.transaction(() => {
      // Recheck after taking the writer lock so simultaneous openers can converge.
      const sql = tableSql(db);
      if (isCanonical(sql)) return;
      if (!sql) {
        db.exec(CREATE_ORGS);
        return;
      }
      if (foreignKeys.get()?.foreign_keys === 1) {
        throw new Error('Org schema migration requires a transaction with foreign keys disabled');
      }
      rebuildOrgs(db);
      if (restoreForeignKeys) {
        const dependents = db.query<{ name: string }, []>(`
          SELECT DISTINCT schema.name FROM sqlite_schema AS schema, pragma_foreign_key_list(schema.name) AS fk
          WHERE schema.type = 'table' AND fk."table" = 'orgs' COLLATE NOCASE
        `).all();
        const check = db.query('SELECT * FROM pragma_foreign_key_check(?) WHERE parent = ? COLLATE NOCASE');
        for (const { name } of dependents) {
          if (check.get(name, 'orgs')) throw new Error(`Invalid org reference after migration in ${name}`);
        }
      }
    }).immediate();
  } finally {
    if (restoreForeignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}
