// NEXUS · world guide store — the versioned world model in the nexus world ledger (WORLD-GUIDE-VIA-NEXUS).
//
// Same database as the desired ↔ observed ledger (<stateRoot>/nexus/world.db · ../store.ts) — one more table, no new ledger:
//   world_guide  one row per version (adapter · source hash · model JSON · writer · signature · at)
// Writes: the guardian only (대표 12-02 22:2x «수호자 누군가가 현재 세계에 대한 안내») — signed with the GUARDIAN writer key through
// the same guard as desired writes (../guard.ts · HMAC over the canonical payload). A model whose source hash equals the latest
// version is not a new version (the cache key = the sources' hash · an org change = a new hash = a new version on the next refresh).
// Reads: anyone (an elan at wake · `eln world guide` · GET /v1/ops/world/guide).
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { verifyDesiredWriter, WorldWriteRejected } from '../guard.js';
import { worldDbPath } from '../store.js';
import { validateWorldModel, type WorldModel } from './model.js';

/** The only subject that may write the guide. */
export const GUIDE_WRITER = 'GUARDIAN';

export interface GuideRow {
  readonly version: number;
  readonly adapter: string;
  readonly sourceHash: string;
  readonly model: WorldModel;
  readonly writtenBy: string;
  readonly at: string;
}
export interface GuideRead extends GuideRow { readonly ageMin: number }

/** The signed payload — the CLI signs and the store verifies the same object. */
export const guideWritePayload = (model: WorldModel): Record<string, unknown> => ({ guide: 'world-model/1', adapter: model.adapter, sourceHash: model.sourceHash });

export class GuideStore {
  private readonly db: Database;
  constructor(private readonly stateRoot: string, private readonly now: () => Date = () => new Date()) {
    const path = worldDbPath(stateRoot);
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.run('PRAGMA journal_mode = WAL;');
    this.db.run(`CREATE TABLE IF NOT EXISTS world_guide (
      version INTEGER PRIMARY KEY AUTOINCREMENT,
      adapter TEXT NOT NULL,
      source_hash TEXT NOT NULL,
      model TEXT NOT NULL,
      written_by TEXT NOT NULL,
      signature TEXT NOT NULL,
      at TEXT NOT NULL
    )`);
  }

  /** Put a model. Refused (throws) unless signed by GUARDIAN and valid · unchanged source hash → `changed: false`, same version. */
  put(model: WorldModel, writer: { readonly by: string; readonly signature: string }): { version: number; changed: boolean } {
    if (writer.by !== GUIDE_WRITER) throw new WorldWriteRejected('not-a-writer', writer.by, `only ${GUIDE_WRITER} writes the world guide`);
    verifyDesiredWriter(this.stateRoot, writer, guideWritePayload(model));
    const errors = validateWorldModel(model);
    if (errors.length) throw new Error(`world guide: invalid model — ${errors.slice(0, 5).join(' · ')}`);
    const last = this.latestRow();
    if (last && last.source_hash === model.sourceHash && last.adapter === model.adapter) return { version: last.version, changed: false };
    const at = this.now().toISOString();
    const r = this.db.prepare('INSERT INTO world_guide (adapter, source_hash, model, written_by, signature, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(model.adapter, model.sourceHash, JSON.stringify(model), writer.by, writer.signature, at);
    return { version: Number(r.lastInsertRowid), changed: true };
  }

  private latestRow(): { version: number; adapter: string; source_hash: string; model: string; written_by: string; at: string } | null {
    return this.db.query('SELECT version, adapter, source_hash, model, written_by, at FROM world_guide ORDER BY version DESC LIMIT 1').get() as never ?? null;
  }

  /** The latest model with its age (minutes since the guardian last wrote a new version or confirmed it — see `touch`). */
  latest(): GuideRead | null {
    const r = this.latestRow();
    if (!r) return null;
    let model: WorldModel;
    try { model = JSON.parse(r.model) as WorldModel; } catch { return null; }
    const c = this.confirmedAt();
    const seen = c && Date.parse(c) > Date.parse(r.at) ? c : r.at;
    return { version: r.version, adapter: r.adapter, sourceHash: r.source_hash, model, writtenBy: r.written_by, at: r.at,
      ageMin: Math.max(0, Math.floor((this.now().getTime() - Date.parse(seen)) / 60_000)) };
  }

  /** The guardian re-read the sources and nothing changed: freshness is renewed without a new version. */
  touch(): void {
    this.db.run('CREATE TABLE IF NOT EXISTS world_guide_seen (id INTEGER PRIMARY KEY CHECK (id = 1), at TEXT NOT NULL)');
    this.db.prepare('INSERT INTO world_guide_seen (id, at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at').run(this.now().toISOString());
  }
  private confirmedAt(): string | null {
    try { return (this.db.query('SELECT at FROM world_guide_seen WHERE id = 1').get() as { at?: string } | null)?.at ?? null; } catch { return null; }
  }

  history(limit = 20): { version: number; adapter: string; sourceHash: string; at: string }[] {
    return (this.db.query('SELECT version, adapter, source_hash, at FROM world_guide ORDER BY version DESC LIMIT ?').all(limit) as { version: number; adapter: string; source_hash: string; at: string }[])
      .map(r => ({ version: r.version, adapter: r.adapter, sourceHash: r.source_hash, at: r.at }));
  }

  close(): void { this.db.close(); }
}
