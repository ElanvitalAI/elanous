import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pruneTriggerLedger, tickGuardPolicy, triggerLedgerArchivePath } from './trigger-tick-guard.js';

const now = new Date('2026-01-08T00:00:00Z');

function withLedger(check: (db: Database, archivePath: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'trigger-retention-'));
  const path = join(dir, 'registry.db');
  const db = new Database(path);
  try {
    db.exec('PRAGMA page_size = 4096; CREATE TABLE graph_trigger_fires (graph_id TEXT, window TEXT, status TEXT, payload TEXT)');
    check(db, triggerLedgerArchivePath(path));
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function archivedPayloads(path: string): string[] {
  const archive = new Database(path, { readonly: true });
  try {
    return archive.query<{ payload: string }, []>(
      "SELECT json_extract(row_json, '$.payload') AS payload FROM trigger_ledger_archive WHERE source_table = 'graph_trigger_fires' ORDER BY payload",
    ).all().map(row => row.payload);
  } finally {
    archive.close();
  }
}

test('age retention archives the original row and preserves open and newest fires', () => withLedger((db, archive) => {
  const put = db.query('INSERT INTO graph_trigger_fires VALUES (?, ?, ?, ?)');
  put.run('a', '2020-01-01', 'done', 'evidence');
  put.run('a', '2020-01-02', 'running', 'open');
  put.run('a', '2026-01-07', 'done', 'newest');
  // Source: #45772 — the production cap is 250 MB.
  expect(pruneTriggerLedger(db, now, tickGuardPolicy())).toMatchObject({ fires: 1, maxBytes: 250_000_000, sizePressure: false });
  expect(db.query('SELECT payload FROM graph_trigger_fires ORDER BY window').all()).toEqual([{ payload: 'open' }, { payload: 'newest' }]);
  expect(archivedPayloads(archive)).toEqual(['evidence']);
}));

test('size pressure archives recent history in bounded batches and reclaims registry pages', () => withLedger((db, archive) => {
  const put = db.query('INSERT INTO graph_trigger_fires VALUES (?, ?, ?, ?)');
  put.run('a', '2026-01-04', 'done', 'old');
  put.run('a', '2026-01-05', 'done', 'x'.repeat(24_000));
  put.run('a', '2026-01-06', 'running', 'open');
  put.run('a', '2026-01-07', 'done', 'newest');
  const policy = { ...tickGuardPolicy(), retentionBatchRows: 1, retentionMaxBytes: 16_384 };
  expect(pruneTriggerLedger(db, now, policy)).toMatchObject({ fires: 1, sizePressure: true });
  expect(archivedPayloads(archive)).toEqual(['old']);
  const compacted = pruneTriggerLedger(db, now, policy);
  expect(compacted).toMatchObject({ fires: 1, sizePressure: true });
  expect(compacted.sizeBytes).toBe(8192);
  expect(statSync(db.filename).size).toBe(8192);
  expect(db.query('SELECT payload FROM graph_trigger_fires ORDER BY window').all()).toEqual([{ payload: 'open' }, { payload: 'newest' }]);
  expect(archivedPayloads(archive).map(payload => payload.length)).toEqual([3, 24_000]);
  expect(pruneTriggerLedger(db, now, policy)).toMatchObject({ fires: 0, sizePressure: false });
}));

test('a failed source delete is safe to retry without duplicating the archive row', () => withLedger((db, archive) => {
  db.exec(`INSERT INTO graph_trigger_fires VALUES ('a', '2020-01-01', 'done', 'evidence'), ('a', '2026-01-07', 'done', 'newest');
    CREATE TRIGGER fail_delete BEFORE DELETE ON graph_trigger_fires BEGIN SELECT RAISE(ABORT, 'delete failed'); END;`);
  expect(() => pruneTriggerLedger(db, now, tickGuardPolicy())).toThrow('delete failed');
  expect(db.query('SELECT payload FROM graph_trigger_fires ORDER BY window').all()).toEqual([{ payload: 'evidence' }, { payload: 'newest' }]);
  expect(archivedPayloads(archive)).toEqual(['evidence']);
  db.exec('DROP TRIGGER fail_delete');
  expect(pruneTriggerLedger(db, now, tickGuardPolicy()).fires).toBe(1);
  expect(archivedPayloads(archive)).toEqual(['evidence']);
}));
