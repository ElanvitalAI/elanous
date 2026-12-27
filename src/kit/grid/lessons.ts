// HQ's shared lesson ledger. Each evidence row is inserted transactionally, so retries and concurrent carriers cannot lose one another.
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { parseDenylist, scanForNames } from '../customer-name-guard/index.js';
import type { WorkEnvelope } from './envelope.js';

export interface LessonProposal { readonly text: string; readonly evidence: string }
export interface Lesson { readonly kind: string; readonly text: string; readonly evidence: readonly { batch: string; envelope: string; evidence: string }[] }
const address = /\bssh\s+\S+|\b[\w.-]+@[a-z][\w.-]*|\b(?:\d{1,3}\.){3}\d{1,3}\b|\blocalhost\b|(?<![\w/.-])(?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|internal|local|edu|gov)\b/iu;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** A missing or unreadable name list fails closed, not as an empty list. */
export function lessonSafe(root: string, text: string, hosts: readonly string[]): boolean {
  if (!text.trim() || text.length > 1200 || redactSecretText(text) !== text || address.test(text)) return false;
  let names: string[];
  try { names = parseDenylist(readFileSync(join(root, 'land-graph', 'customer-names.txt'), 'utf8')); } catch { return false; }
  if (scanForNames({ title: text, added: [] }, names).length) return false;
  return !hosts.some(host => host && new RegExp(`(?<![\\p{L}\\p{N}])${escape(host)}(?![\\p{L}\\p{N}])`, 'iu').test(text));
}
function open(root: string): Database {
  const dir = join(root, 'memory'); mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, 'grid-lessons.sqlite'));
  db.run('PRAGMA busy_timeout = 5000');
  db.run('CREATE TABLE IF NOT EXISTS lessons (kind TEXT NOT NULL, lesson TEXT NOT NULL, writer TEXT NOT NULL, PRIMARY KEY(kind, lesson))');
  db.run('CREATE TABLE IF NOT EXISTS evidence (kind TEXT NOT NULL, lesson TEXT NOT NULL, batch TEXT NOT NULL, envelope TEXT NOT NULL, evidence TEXT NOT NULL, PRIMARY KEY(kind, lesson, batch, envelope, evidence))');
  return db;
}
/** Called only by HQ after it reads the captain's completed receipt. */
export function recordLessons(root: string, batch: string, piece: WorkEnvelope, envelope: string, proposals: readonly LessonProposal[], hosts: readonly string[]): void {
  const accepted = proposals.filter(p => typeof p?.text === 'string' && typeof p.evidence === 'string' && lessonSafe(root, p.text, hosts) && lessonSafe(root, p.evidence, hosts));
  if (!accepted.length) return;
  const db = open(root);
  try {
    const insertLesson = db.query('INSERT OR IGNORE INTO lessons VALUES (?, ?, ?)');
    const insert = db.query('INSERT OR IGNORE INTO evidence VALUES (?, ?, ?, ?, ?)');
    db.transaction(() => { for (const p of accepted) { const text = p.text.trim().replace(/\s+/gu, ' '); insertLesson.run(piece.kind, text, 'HQ'); insert.run(piece.kind, text, batch, envelope, p.evidence.trim()); } })();
  } finally { db.close(); }
}
/** Group by exact normalized lesson and work kind. Recheck the current privacy list before leaving HQ. */
export function recallLessons(root: string, hosts: readonly string[]): Lesson[] {
  const db = open(root);
  try {
    const rows = db.query('SELECT kind, lesson, batch, envelope, evidence FROM evidence ORDER BY kind, lesson, batch, envelope, evidence').all() as { kind: string; lesson: string; batch: string; envelope: string; evidence: string }[];
    const result: Lesson[] = [];
    for (const r of rows) {
      if (!lessonSafe(root, r.kind, hosts) || !lessonSafe(root, r.lesson, hosts) || !lessonSafe(root, r.evidence, hosts)) continue;
      let entry = result.at(-1);
      if (!entry || entry.kind !== r.kind || entry.text !== r.lesson) { entry = { kind: r.kind, text: r.lesson, evidence: [] }; result.push(entry); }
      (entry.evidence as { batch: string; envelope: string; evidence: string }[]).push({ batch: r.batch, envelope: r.envelope, evidence: r.evidence });
    }
    return result;
  } finally { db.close(); }
}
