import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { ensureOrgsSchema } from './org-schema';

test('upgrades an org ledger while preserving memberships and backfilling updated_at', () => {
  using db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE orgs (
      id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'enterprise-trial',
      trial_ends_at TEXT, status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active', 'grace', 'suspended')),
      settings_json TEXT NOT NULL DEFAULT '{"appApprovalRequired":false}',
      created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    INSERT INTO orgs VALUES ('org-1', 'studio', 'Studio', 'paid', NULL, 'grace',
      '{"appApprovalRequired":true}', 'admin', 'created');
    CREATE TABLE org_memberships (
      org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, member_id TEXT NOT NULL
    );
    INSERT INTO org_memberships VALUES ('org-1', 'member');
  `);
  ensureOrgsSchema(db);
  expect(db.query('SELECT * FROM orgs').get()).toEqual({
    id: 'org-1', slug: 'studio', display_name: 'Studio', plan: 'paid',
    trial_ends_at: null, status: 'grace', settings_json: '{"appApprovalRequired":true}',
    created_by: 'admin', created_at: 'created', updated_at: 'created', quota_bytes: null,
  });
  expect(db.query('SELECT * FROM org_memberships').all()).toEqual([{ org_id: 'org-1', member_id: 'member' }]);
  expect(db.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
});

test.each([
  {
    source: 'admin store',
    schema: `id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE COLLATE NOCASE, display_name TEXT NOT NULL,
      plan TEXT NOT NULL, trial_ends_at TEXT, status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active', 'grace', 'suspended')),
      settings_json TEXT NOT NULL DEFAULT '{"appApprovalRequired":false}',
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
    row: "'org-1', 'studio', 'Studio', 'paid', 'trial-end', 'suspended', '{\"appApprovalRequired\":true}', 'admin', 'created', 'updated'",
    expected: { status: 'suspended', settings_json: '{"appApprovalRequired":true}', created_by: 'admin' },
  },
  {
    source: 'market store',
    schema: `id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', plan_id TEXT NOT NULL DEFAULT 'enterprise-trial',
      trial_ends_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL`,
    row: "'org-1', 'studio', 'Studio', 'deleted', 'paid', 'trial-end', 'created', 'updated'",
    expected: { status: 'deleted' },
  },
  {
    source: 'workshop provisioner',
    schema: `org_id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      plan TEXT NOT NULL, trial_ends_at TEXT NOT NULL, quota_bytes INTEGER NOT NULL, created_at TEXT NOT NULL`,
    row: "'org-1', 'studio', 'Studio', 'paid', 'trial-end', 1234, 'created'",
    expected: { quota_bytes: 1234, updated_at: 'created' },
  },
  {
    source: 'workshop simulation',
    schema: `org_id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT NOT NULL,
      trial_ends_at TEXT NOT NULL, quota_bytes INTEGER NOT NULL`,
    row: "'org-1', 'Studio', 'paid', 'trial-end', 1234",
    expected: { slug: 'org-1', quota_bytes: 1234, created_at: '', updated_at: '' },
  },
  {
    source: 'ledger before settings',
    schema: `id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'enterprise-trial', trial_ends_at TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'grace', 'suspended')),
      created_by TEXT NOT NULL, created_at TEXT NOT NULL`,
    row: "'org-1', 'studio', 'Studio', 'paid', 'trial-end', 'active', 'admin', 'created'",
    expected: { created_by: 'admin', updated_at: 'created' },
  },
])('preserves the $source variant and leaves repeated initialization unchanged', ({ schema, row, expected }) => {
  using db = new Database(':memory:');
  db.exec(`CREATE TABLE orgs (${schema}); INSERT INTO orgs VALUES (${row});`);

  ensureOrgsSchema(db);
  const orgs = db.query('SELECT * FROM orgs');
  const migrated = {
    id: 'org-1', slug: 'studio', display_name: 'Studio', plan: 'paid',
    trial_ends_at: 'trial-end', status: 'active', settings_json: '{"appApprovalRequired":false}',
    created_by: '', created_at: 'created', updated_at: 'updated', quota_bytes: null,
    ...expected,
  };
  expect(orgs.all()).toEqual([migrated]);

  const schemaVersion = db.query('PRAGMA schema_version');
  const version = schemaVersion.get();
  ensureOrgsSchema(db);
  expect(orgs.all()).toEqual([migrated]);
  expect(schemaVersion.get()).toEqual(version);
  expect(db.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 0 });
});

test('creates the canonical schema on a fresh database with defaults and case-insensitive slugs', () => {
  using db = new Database(':memory:');
  ensureOrgsSchema(db);
  const insert = db.query(`
    INSERT INTO orgs (id, slug, display_name, created_by, created_at, updated_at)
    VALUES (?, ?, 'Studio', 'admin', 'created', 'created')
  `);
  insert.run('org-1', 'Studio');
  expect(() => insert.run('org-2', 'studio')).toThrow('UNIQUE constraint failed');
  expect(db.query('SELECT * FROM orgs').all()).toEqual([{
    id: 'org-1', slug: 'Studio', display_name: 'Studio', plan: 'enterprise-trial',
    trial_ends_at: null, status: 'active', settings_json: '{"appApprovalRequired":false}',
    created_by: 'admin', created_at: 'created', updated_at: 'created', quota_bytes: null,
  }]);
});

test('rolls back the table swap and restores foreign keys if an old index cannot be rebuilt', () => {
  using db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE orgs (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active', plan_id TEXT NOT NULL DEFAULT 'enterprise-trial',
      trial_ends_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE INDEX orgs_legacy_name ON orgs(name);
    INSERT INTO orgs VALUES ('org-1', 'studio', 'Studio', 'active', 'paid', NULL, 'created', 'updated');
    CREATE TABLE org_memberships (org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE);
    INSERT INTO org_memberships VALUES ('org-1');
  `);
  const schema = db.query('SELECT * FROM sqlite_schema ORDER BY name');
  const originalSchema = schema.all();
  const rows = db.query('SELECT * FROM orgs');
  const originalRows = rows.all();

  expect(() => ensureOrgsSchema(db)).toThrow('no such column: name');
  expect(schema.all()).toEqual(originalSchema);
  expect(rows.all()).toEqual(originalRows);
  expect(db.query('SELECT * FROM org_memberships').all()).toEqual([{ org_id: 'org-1' }]);
  expect(db.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });

  db.exec('DROP INDEX orgs_legacy_name');
  ensureOrgsSchema(db);
  expect(db.query('SELECT display_name FROM orgs').all()).toEqual([{ display_name: 'Studio' }]);
});
