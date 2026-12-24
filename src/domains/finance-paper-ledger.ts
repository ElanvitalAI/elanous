import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { evaluatePaperRule } from './trade-mandate.js';

/** One durable decision per event in this workspace. No broker or external effect is involved. */
export function recordPaperRule(root: string, ruleValue: unknown, eventValue: unknown): Record<string, unknown> {
  const result = evaluatePaperRule(ruleValue, eventValue);
  const rule = ruleValue as Record<string, unknown>, event = eventValue as Record<string, unknown>;
  const eventId = (event.id as string).trim();
  // Only semantic input fields participate; object key order and surrounding whitespace do not.
  const fingerprint = createHash('sha256').update(JSON.stringify([
    (rule.symbol as string).trim().toUpperCase(), rule.side, rule.when, rule.price, rule.quantity,
    eventId, (event.symbol as string).trim().toUpperCase(), event.price,
  ])).digest('hex');
  const dir = join(root, 'finance');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Database(join(dir, 'paper-rules.sqlite'), { create: true });
  try {
    db.run('PRAGMA busy_timeout = 5000');
    db.run('CREATE TABLE IF NOT EXISTS decisions (event_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL)');
    return db.transaction(() => {
      const inserted = db.query('INSERT OR IGNORE INTO decisions (event_id, fingerprint, result) VALUES (?, ?, ?)')
        .run(eventId, fingerprint, JSON.stringify(result));
      const row = db.query('SELECT fingerprint, result FROM decisions WHERE event_id = ?').get(eventId) as { fingerprint: string; result: string } | null;
      if (!row || row.fingerprint !== fingerprint) throw new Error('Event identity already used with different rule or event data');
      const stored = JSON.parse(row.result) as unknown;
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('Invalid paper decision record');
      return { ...stored, replayed: inserted.changes === 0 };
    }).immediate();
  } finally { db.close(); }
}
