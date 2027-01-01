// Counts provider attempts made through the instant-app ask/translate door, not historical usage or other app kinds.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const INSTANT_AI_CALL_SOURCE = 'instant-app ask/translate provider attempts' as const;
export const INSTANT_SENT_SOURCE = 'instant-app ask/translate request bytes' as const;
export const USAGE_LEDGER_UNREADABLE_LINE = 'Usage ledger could not be read' as const;

export type InstantAiUsage =
  | {
      readonly calls: number;
      readonly since: string;
      readonly source: typeof INSTANT_AI_CALL_SOURCE;
      readonly sentBytes: number;
      readonly sentSince: string | null;
      readonly sentSource: typeof INSTANT_SENT_SOURCE;
    }
  | {
      readonly unreadable: true;
      readonly source: typeof INSTANT_AI_CALL_SOURCE;
    };

export type ShownInstantAiUsage =
  | (Extract<InstantAiUsage, { readonly calls: number }> & { readonly sentLabel: string })
  | {
      readonly unreadable: true;
      readonly source: typeof INSTANT_AI_CALL_SOURCE;
      readonly line: typeof USAGE_LEDGER_UNREADABLE_LINE;
    };

const filename = (root: string) => join(root, 'ai-usage.sqlite');

function openUsage(root: string): Database {
  mkdirSync(root, { recursive: true });
  const db = new Database(filename(root), { create: true });
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('CREATE TABLE IF NOT EXISTS calls (slug TEXT PRIMARY KEY, count INTEGER NOT NULL, since TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS sent (slug TEXT PRIMARY KEY, bytes INTEGER NOT NULL, since TEXT NOT NULL)');
  return db;
}

export function recordInstantAiCall(root: string, slug: string): void {
  const db = openUsage(root);
  try {
    db.query('INSERT INTO calls (slug, count, since) VALUES (?, 1, ?) ON CONFLICT(slug) DO UPDATE SET count = count + 1').run(slug, new Date().toISOString());
  } finally { db.close(); }
}

export function recordInstantSent(root: string, slug: string, bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('invalid instant app sent bytes');
  const db = openUsage(root);
  try {
    db.query('INSERT INTO sent (slug, bytes, since) VALUES (?, ?, ?) ON CONFLICT(slug) DO UPDATE SET bytes = bytes + excluded.bytes').run(slug, bytes, new Date().toISOString());
  } finally { db.close(); }
}

export function sentLabel(bytes: number): string {
  if (bytes === 0) return '0';
  if (bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MB`;
  return `${bytes} bytes`;
}

export function shownInstantAiUsage(usage: InstantAiUsage | null): ShownInstantAiUsage {
  if (usage && 'unreadable' in usage) {
    return { unreadable: true, source: INSTANT_AI_CALL_SOURCE, line: USAGE_LEDGER_UNREADABLE_LINE };
  }
  const sentBytes = usage?.sentBytes ?? 0;
  return {
    calls: usage?.calls ?? 0,
    since: usage?.since ?? '',
    source: INSTANT_AI_CALL_SOURCE,
    sentBytes,
    sentSince: usage?.sentSince ?? null,
    sentSource: INSTANT_SENT_SOURCE,
    sentLabel: sentLabel(sentBytes),
  };
}

export function readInstantAiUsage(root: string, slug: string): InstantAiUsage | null {
  if (!existsSync(filename(root))) return null;
  let db: Database | undefined;
  try {
    db = new Database(filename(root), { readonly: true });
    db.exec('PRAGMA busy_timeout = 5000');
    const row = db.query('SELECT count, since FROM calls WHERE slug = ?').get(slug) as { count: number; since: string } | null;
    const sent = (() => {
      try { return db!.query('SELECT bytes, since FROM sent WHERE slug = ?').get(slug) as { bytes: number; since: string } | null; }
      catch { return null; }
    })();
    if (!row && !sent) return null;
    if (row && (!Number.isSafeInteger(row.count) || row.count < 1 || !Number.isFinite(Date.parse(row.since)))) {
      return { unreadable: true, source: INSTANT_AI_CALL_SOURCE };
    }
    if (sent && (!Number.isSafeInteger(sent.bytes) || sent.bytes < 0 || !Number.isFinite(Date.parse(sent.since)))) {
      return { unreadable: true, source: INSTANT_AI_CALL_SOURCE };
    }
    return {
      calls: row?.count ?? 0,
      since: row?.since ?? sent!.since,
      source: INSTANT_AI_CALL_SOURCE,
      sentBytes: sent?.bytes ?? 0,
      sentSince: sent?.since ?? null,
      sentSource: INSTANT_SENT_SOURCE,
    };
  } catch {
    return { unreadable: true, source: INSTANT_AI_CALL_SOURCE };
  } finally {
    try { db?.close(); } catch { /* a broken ledger must not fail the close either */ }
  }
}
