import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactSecretText } from '../debug/secret-redaction.js';

export type QuickText = { word: string; name: string; text: string; used: number; changed: string };
const WORD = /^\S{1,40}$/u; // not-policy: shortcut length and no-whitespace rule from the quick texts contract
const MAX_TEXT = 10_000; // not-policy: maximum snippet length specified by the quick texts contract

/** «{{date}}» and «{{time}}» of who presses; the computer that keeps the texts may stand in another time zone. */
export interface Stamp { readonly date: string; readonly time: string }
const stampOf = (now: Date): Stamp => ({ date: [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-'),
  time: [String(now.getHours()).padStart(2, '0'), String(now.getMinutes()).padStart(2, '0')].join(':') });
/** A stamp that a page sent, else null. */
export function readStamp(value: unknown): Stamp | null {
  const { date, time } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && typeof time === 'string' && /^\d{2}:\d{2}$/.test(time) ? { date, time } : null;
}

export class QuickTextError extends Error {
  constructor(readonly code: 'invalid' | 'secret') { super(code); }
}
function validate(word: unknown, name: unknown, text: unknown): asserts word is string {
  if (typeof word !== 'string' || !WORD.test(word) || typeof name !== 'string' || typeof text !== 'string' || text.length > MAX_TEXT) throw new QuickTextError('invalid');
  if ([word, name, text].some(value => redactSecretText(value) !== value)) throw new QuickTextError('secret');
}

/** Each request uses a short-lived connection. SQLite serializes migration and writes across processes. */
export class QuickTexts {
  private db: Database;
  migrationWarning: string | undefined;
  constructor(root: string, legacyPath: string) {
    const file = join(root, 'quick-texts.sqlite');
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new Database(file, { create: true });
    chmodSync(file, 0o600);
    this.db.run('PRAGMA busy_timeout = 5000'); // not-policy: bounded SQLite lock wait in milliseconds
    this.db.run('CREATE TABLE IF NOT EXISTS texts (word TEXT PRIMARY KEY, name TEXT NOT NULL, text TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, changed TEXT NOT NULL)');
    this.db.run('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY)');
    try {
      this.db.transaction(() => {
        if (this.db.query('SELECT key FROM meta WHERE key = ?').get('legacy')) return;
        let rows: unknown;
        try { rows = JSON.parse(readFileSync(legacyPath, 'utf8')); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') rows = {};
          else { this.migrationWarning = 'Could not read desktop snippets.json'; return; }
        }
        if (!rows || typeof rows !== 'object' || Array.isArray(rows)) { this.migrationWarning = 'Could not read desktop snippets.json'; return; }
        for (const [word, text] of Object.entries(rows)) {
          try { validate(word, word, text); }
          catch { this.migrationWarning = 'Some desktop snippets.json entries could not be migrated'; continue; }
          this.db.query('INSERT OR IGNORE INTO texts (word,name,text,changed) VALUES (?,?,?,?)').run(word, word, text as string, new Date().toISOString());
        }
        this.db.query('INSERT INTO meta (key) VALUES (?)').run('legacy');
      }).immediate();
    } catch (error) { this.db.close(); throw error; }
  }
  close(): void { this.db.close(); }
  list(): QuickText[] { return this.db.query('SELECT word,name,text,used,changed FROM texts ORDER BY word').all() as QuickText[]; }
  save(word: unknown, name: unknown, text: unknown): void {
    validate(word, name, text);
    this.db.query('INSERT INTO texts (word,name,text,changed) VALUES (?,?,?,?) ON CONFLICT(word) DO UPDATE SET name=excluded.name,text=excluded.text,changed=excluded.changed').run(word, name as string, text as string, new Date().toISOString());
  }
  /** Give a shared text a fresh shortcut without overwriting an existing one. */
  addShared(text: string): string {
    const word = randomUUID();
    validate(word, '', text);
    this.db.query('INSERT INTO texts (word,name,text,changed) VALUES (?,?,?,?)').run(word, '', text, new Date().toISOString());
    return word;
  }
  delete(word: string): void { this.db.query('DELETE FROM texts WHERE word = ?').run(word); }
  expand(word: string, values: Record<string, string>, clipboard: string, at: Stamp = stampOf(new Date())): { text: string; cursor: number; needs: string[] } | null {
    const row = this.db.query('SELECT text FROM texts WHERE word = ?').get(word) as { text: string } | null;
    if (!row) return null;
    let text = '', cursor: number | undefined, index = 0;
    const needs: string[] = [];
    for (const match of row.text.matchAll(/\{\{(date|time|clipboard|cursor|ask:([^{}]+))\}\}/g)) {
      text += row.text.slice(index, match.index);
      const token = match[1]!;
      if (token === 'date') text += at.date;
      else if (token === 'time') text += at.time;
      else if (token === 'clipboard') text += clipboard;
      else if (token === 'cursor') { cursor ??= text.length; }
      else { const name = match[2]!; if (Object.hasOwn(values, name)) text += values[name]; else { if (!needs.includes(name)) needs.push(name); text += match[0]; } }
      index = match.index! + match[0].length;
    }
    text += row.text.slice(index);
    if (!needs.length) this.db.query('UPDATE texts SET used = used + 1 WHERE word = ?').run(word);
    return { text, cursor: cursor ?? text.length, needs };
  }
}
