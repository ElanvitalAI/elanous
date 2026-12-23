// DIR-ROUTE-PIN-COORD — route pinning asks the release ledger which id-shaped tokens are registered cells (read-only).
import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registeredCellIds } from './feature-store.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('registered ids come from the ledger; an absent ledger answers null (caller strips nothing)', () => {
  const root = mkdtempSync(join(tmpdir(), 'cell-ids-')); roots.push(root);
  expect(registeredCellIds(['APP-BUILD-TOOLS-IN-DAEMON-TURN'], root)).toBeNull();
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'), { create: true });
  db.exec('CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL)');
  db.query('INSERT INTO features VALUES (?, ?, NULL, NULL, ?)').run('APP-BUILD-TOOLS-IN-DAEMON-TURN', 'cell', '2026-12-19T00:00:00Z');
  db.close();
  expect([...registeredCellIds(['APP-BUILD-TOOLS-IN-DAEMON-TURN', 'WEB-APP', 'WEB-APP-FRONTEND'], root)!]).toEqual(['APP-BUILD-TOOLS-IN-DAEMON-TURN']);
  expect(registeredCellIds([], root)!.size).toBe(0);
});
