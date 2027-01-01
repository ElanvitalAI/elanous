import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from '../../debug/secret-redaction.js';
import type { SaidWord } from '../../quick/said.js';

const LIMIT = 100; // not-policy: maximum recognizer hints and dictionary entries
const LENGTH = 200; // not-policy: maximum length of one spoken spelling

/** Owner's dictionary, separate from conversation content. */
export class SaidStore {
  private db: Database;
  constructor(root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const path = join(root, 'quick-said.sqlite');
    this.db = new Database(path, { create: true });
    chmodSync(path, 0o600);
    this.db.run('PRAGMA busy_timeout = 5000'); // not-policy: bounded SQLite lock wait in milliseconds
    this.db.run('CREATE TABLE IF NOT EXISTS words (heard TEXT PRIMARY KEY, meant TEXT NOT NULL)');
  }
  close(): void { this.db.close(); }
  list(): SaidWord[] { return this.db.query('SELECT heard, meant FROM words ORDER BY heard').all() as SaidWord[]; }
  save(heard: unknown, meant: unknown): boolean {
    if (typeof heard !== 'string' || typeof meant !== 'string' || [heard, meant].some(s => !s.trim() || s !== s.trim() || s.length > LENGTH || /[\r\n\u0000-\u001f]/.test(s) || redactSecretText(s) !== s)) return false;
    return this.db.transaction(() => {
      const exists = this.db.query('SELECT heard FROM words WHERE heard = ?').get(heard);
      if (!exists && this.list().length >= LIMIT) return false;
      this.db.query('INSERT INTO words (heard, meant) VALUES (?, ?) ON CONFLICT(heard) DO UPDATE SET meant=excluded.meant').run(heard, meant);
      return true;
    }).immediate();
  }
  delete(heard: string): void { this.db.query('DELETE FROM words WHERE heard = ?').run(heard); }
}

export async function handleQuickSaid(req: Request, root: string): Promise<Response> {
  let store: SaidStore | undefined;
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
  try {
    store = new SaidStore(root);
    if (req.method === 'GET') {
      const words = store.list();
      return reply({ words, hints: [...new Set(words.map(w => w.meant))].slice(0, LIMIT) });
    }
    if (req.method !== 'POST' && req.method !== 'DELETE') return reply({ error: 'method-not-allowed' }, 405);
    const body = await req.json() as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'invalid' }, 400);
    if (req.method === 'DELETE') {
      if (typeof body.heard !== 'string') return reply({ error: 'invalid' }, 400);
      store.delete(body.heard); return reply({ deleted: true });
    }
    return store.save(body.heard, body.meant) ? reply({ saved: true }) : reply({ error: 'invalid' }, 400);
  } catch (error) { return error instanceof SyntaxError ? reply({ error: 'invalid' }, 400) : reply({ error: 'unavailable' }, 503); }
  finally { store?.close(); }
}
