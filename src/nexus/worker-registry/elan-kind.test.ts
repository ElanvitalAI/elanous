// LOOP-AGENT-V5 — worker registry v4 → v5: an existing table (CHECK without 'elan') is rebuilt, its rows kept, and an Elan's own row
// (kind 'elan') registers. Literals only (rule 11).
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateWorkerRegistry, WORKER_REGISTRY_SCHEMA_VERSION } from './schema.js';
import { WorkerRegistryStore } from './store.js';

test('v4 table (browser, no elan) → current schema: rows kept · kind elan accepted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wr-v5-'));
  const dbPath = join(dir, 'worker-registry.db');
  try {
    const legacy = new Database(dbPath);
    legacy.exec(`
      PRAGMA user_version = 4;
      CREATE TABLE workers (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('shell','script','inline-agent','pane-agent','cli','browser')),
        goal TEXT, command TEXT, host TEXT, parent TEXT, fanout TEXT, owner TEXT, budget TEXT, isolation TEXT,
        generation INTEGER NOT NULL DEFAULT 1,
        role TEXT CHECK (role IS NULL OR role IN ('king','op','coord','peer','child')),
        siblings_json TEXT, children_json TEXT, cost_ms INTEGER, latency_ms INTEGER, risk TEXT,
        capabilities_json TEXT,
        desired_state TEXT CHECK (desired_state IS NULL OR desired_state IN ('working','idle','needs-approval','done','failed','stalled')),
        actual_state TEXT NOT NULL DEFAULT 'working' CHECK (actual_state IN ('working','idle','needs-approval','done','failed','stalled')),
        pane_id TEXT, event_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO workers (id, kind, goal, actual_state, created_at, updated_at)
      VALUES ('old-browser-1', 'browser', 'keep me', 'working', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    `);
    migrateWorkerRegistry(legacy);
    expect((legacy.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(WORKER_REGISTRY_SCHEMA_VERSION);
    legacy.close();
    const store = new WorkerRegistryStore(dbPath, () => new Date('2026-12-03T00:00:00.000Z'));
    try {
      expect(store.getWorker('old-browser-1')?.goal).toBe('keep me');
      expect(store.registerWorker({ id: 'elan:elan-land-repair-task-1', kind: 'elan', goal: 'repair PR 4201' }).kind).toBe('elan');
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
