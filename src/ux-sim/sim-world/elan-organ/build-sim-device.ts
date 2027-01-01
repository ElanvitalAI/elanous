import { Database } from 'bun:sqlite';
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldDeviceDef, SimWorldScenario } from '../types.js';

export function createLedger(root: string): Database {
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`
    CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT,
      updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);
  `);
  return db;
}

export const simWorldDevices: readonly SimWorldDeviceDef<Database>[] = [{
  id: 'elan-organ',
  title: 'Isolated SQLite release ledger for live organ ticks',
  create: ctx => createLedger(ctx.universeRoot),
  dispose: db => db.close(),
}];

const ledgerScene: SimWorldScenario = {
  id: 'ELAN-ORGAN-RELEASE-LEDGER-DEVICE',
  title: 'Construct the isolated release ledger consumed by the UX organ',
  devices: ['elan-organ'],
  async run(ctx) {
    const db = ctx.device<Database>('elan-organ');
    assert.deepEqual(db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").values(),
      [['assignments'], ['features'], ['release_schedules']]);
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [ledgerScene, {
  id: 'ELAN-ORGAN-BUILD-SIM-DEVICE',
  title: 'Build the isolated release ledger device for organ ticks',
  devices: ['elan-organ'],
  async run(ctx) {
    const db = ctx.device<Database>('elan-organ');
    const actual = db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").values();
    const expected = [['assignments'], ['features'], ['release_schedules']];
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `Organ ledger tables missing: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}` };
  },
}];
