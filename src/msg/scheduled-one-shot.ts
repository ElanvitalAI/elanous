// MSG-POST-AT-ONE-SHOT (0.4.7 P2 · TC):
// One durable door for one-shot scheduled mail wakes (`eln msg post --at <time>`):
// - Persists scheduled envelopes in SQLite (`<stateRoot>/msg/scheduled-one-shot.sqlite`) so they survive restarts.
// - Delivers each scheduled mail EXACTLY ONCE at or after `deliverAt` (even across repeated sweeps and restarts).
// - Provides the `checkOneShotLaunchdAtRatchet` scanner refusing new one-shot launchd StartCalendarInterval plists
//   and `at-HHMM` shell scripts at pregate.
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import type { Message, MessageEnvelope } from './msg-store.js';

export interface ScheduledOneShotMail {
  readonly id: string;
  readonly deliverAt: string;
  readonly envelope: MessageEnvelope;
  readonly status: 'pending' | 'delivered' | 'cancelled';
  readonly createdAt: string;
  readonly deliveredAt: string | null;
  readonly deliveredMsgId: number | null;
}

export interface OneShotRatchetViolation {
  readonly file: string;
  readonly kind: 'one-shot-launchd-plist' | 'at-hhmm-script';
  readonly detail: string;
}

export function scheduledOneShotDbPath(stateRoot: string): string {
  return join(stateRoot, 'msg', 'scheduled-one-shot.sqlite');
}

/** Parse `--at <time>` (ISO-8601, local `HH:MM` next occurrence, or `+<n>m|h`). */
export function parseScheduledAt(raw: string, now: Date = new Date()): string {
  const s = raw.trim();
  if (!s) throw new Error('--at requires a non-empty timestamp');
  const rel = /^\+(\d+)\s*([mh])$/iu.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const mult = unit === 'h' ? 3_600_000 : 60_000;
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`--at relative duration must be positive (${raw})`);
    return new Date(now.getTime() + n * mult).toISOString();
  }
  const hhmm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hhmm) {
    const h = Number(hhmm[1]);
    const m = Number(hhmm[2]);
    if (h < 0 || h > 23 || m < 0 || m > 59) throw new Error(`--at HH:MM out of range (${raw})`);
    const target = new Date(now.getTime());
    target.setHours(h, m, 0, 0);
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
    return target.toISOString();
  }
  const parsed = Date.parse(s);
  if (!Number.isFinite(parsed)) {
    throw new Error(`--at must be ISO-8601, HH:MM, or +<n>m|h (${raw})`);
  }
  return new Date(parsed).toISOString();
}

function openScheduledDb(dbPath: string): Database {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath, { create: true });
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS msg_scheduled_one_shot (
      id TEXT PRIMARY KEY,
      deliver_at TEXT NOT NULL,
      envelope_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'delivered', 'cancelled')),
      created_at TEXT NOT NULL,
      delivered_at TEXT,
      delivered_msg_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_msg_scheduled_pending ON msg_scheduled_one_shot(status, deliver_at);
  `);
  return db;
}

function rowToItem(row: Record<string, unknown>): ScheduledOneShotMail {
  return {
    id: String(row.id),
    deliverAt: String(row.deliver_at),
    envelope: JSON.parse(String(row.envelope_json)) as MessageEnvelope,
    status: String(row.status) as ScheduledOneShotMail['status'],
    createdAt: String(row.created_at),
    deliveredAt: row.delivered_at == null ? null : String(row.delivered_at),
    deliveredMsgId: row.delivered_msg_id == null ? null : Number(row.delivered_msg_id),
  };
}

/** Persist a one-shot scheduled mail wake (survives process restart). */
export function scheduleOneShotMail(
  dbPath: string,
  input: {
    readonly envelope: MessageEnvelope;
    readonly deliverAt: string;
    readonly id?: string;
    readonly now?: Date;
  },
): ScheduledOneShotMail {
  const deliverAtMs = Date.parse(input.deliverAt);
  if (!Number.isFinite(deliverAtMs)) throw new Error(`invalid deliverAt ISO timestamp: ${input.deliverAt}`);
  const deliverAt = new Date(deliverAtMs).toISOString();
  const id = input.id?.trim() || `at-${randomUUID().slice(0, 12)}`;
  const createdAt = (input.now ?? new Date()).toISOString();
  const db = openScheduledDb(dbPath);
  try {
    db.query(
      `INSERT INTO msg_scheduled_one_shot (id, deliver_at, envelope_json, status, created_at)
       VALUES (?, ?, ?, 'pending', ?)`,
    ).run(id, deliverAt, JSON.stringify(input.envelope), createdAt);
    return {
      id,
      deliverAt,
      envelope: input.envelope,
      status: 'pending',
      createdAt,
      deliveredAt: null,
      deliveredMsgId: null,
    };
  } finally {
    db.close();
  }
}

/**
 * Deliver all due one-shot scheduled mails at or before `now` — strictly ONCE per row.
 * Re-running after a restart never duplicates delivery because the SQLite row transitions
 * atomically from `pending` to `delivered` inside an IMMEDIATE transaction.
 */
export function deliverDueOneShotMails(
  dbPath: string,
  postFn: (envelope: MessageEnvelope) => Pick<Message, 'id'>,
  now: Date = new Date(),
): readonly ScheduledOneShotMail[] {
  if (!existsSync(dbPath)) return [];
  const nowIso = now.toISOString();
  const db = openScheduledDb(dbPath);
  try {
    const delivered: ScheduledOneShotMail[] = [];
    const due = db
      .query(
        `SELECT id, deliver_at, envelope_json, status, created_at, delivered_at, delivered_msg_id
           FROM msg_scheduled_one_shot
          WHERE status = 'pending' AND deliver_at <= ?
          ORDER BY deliver_at ASC, id ASC`,
      )
      .all(nowIso) as Record<string, unknown>[];

    for (const raw of due) {
      const item = rowToItem(raw);
      db.exec('BEGIN IMMEDIATE');
      try {
        // Re-check inside transaction so concurrent sweeps / restarts can never double-deliver.
        const fresh = db
          .query(`SELECT status FROM msg_scheduled_one_shot WHERE id = ?`)
          .get(item.id) as { status: string } | null;
        if (!fresh || fresh.status !== 'pending') {
          db.exec('ROLLBACK');
          continue;
        }
        const posted = postFn(item.envelope);
        db.query(
          `UPDATE msg_scheduled_one_shot
              SET status = 'delivered', delivered_at = ?, delivered_msg_id = ?
            WHERE id = ? AND status = 'pending'`,
        ).run(nowIso, posted.id, item.id);
        db.exec('COMMIT');
        delivered.push({
          ...item,
          status: 'delivered',
          deliveredAt: nowIso,
          deliveredMsgId: posted.id,
        });
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* noop */ }
        throw err;
      }
    }
    return delivered;
  } finally {
    db.close();
  }
}

export function listScheduledOneShotMails(
  dbPath: string,
  opts: { readonly status?: ScheduledOneShotMail['status'] } = {},
): readonly ScheduledOneShotMail[] {
  if (!existsSync(dbPath)) return [];
  const db = openScheduledDb(dbPath);
  try {
    const rows = (opts.status
      ? db
          .query(
            `SELECT id, deliver_at, envelope_json, status, created_at, delivered_at, delivered_msg_id
               FROM msg_scheduled_one_shot WHERE status = ? ORDER BY deliver_at ASC, id ASC`,
          )
          .all(opts.status)
      : db
          .query(
            `SELECT id, deliver_at, envelope_json, status, created_at, delivered_at, delivered_msg_id
               FROM msg_scheduled_one_shot ORDER BY deliver_at ASC, id ASC`,
          )
          .all()) as Record<string, unknown>[];
    return rows.map(rowToItem);
  } finally {
    db.close();
  }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.next', 'coverage', '.turbo']);

function walkFiles(dir: string, out: string[] = [], rootDir = dir): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || (dir === rootDir && name === '.elanous-test')) continue;
    const full = join(dir, name);
    let st;
    try { st = statSync(full); } catch { continue; }
    if (st.isDirectory()) walkFiles(full, out, rootDir);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

/**
 * Ratchet checker: rejects any new one-shot launchd `StartCalendarInterval` plist (especially Day-without-Month)
 * and any `at-HHMM` one-shot wake script. Use `eln msg post --at <time>` instead.
 */
export function checkOneShotLaunchdAtRatchet(
  rootDir: string,
  allowlistPrefixes: readonly string[] = [],
): readonly OneShotRatchetViolation[] {
  const violations: OneShotRatchetViolation[] = [];
  for (const absPath of walkFiles(rootDir)) {
    const rel = relative(rootDir, absPath).replace(/\\/g, '/');
    if (allowlistPrefixes.some((p) => rel === p || rel.startsWith(p))) continue;
    const base = basename(absPath);

    // 1) Ban `at-HHMM` one-shot scripts (e.g., at-0930.sh, wake-at-1400.py)
    if (/(?:^|[-_])at-\d{4}(?:\.|$)/iu.test(base) && /\.(?:sh|bash|zsh|py|ts|mjs|js)$/iu.test(base)) {
      violations.push({
        file: rel,
        kind: 'at-hhmm-script',
        detail: `forbidden at-HHMM one-shot script '${base}' — use 'eln msg post --at <time>' instead`,
      });
      continue;
    }

    // 2) Ban new one-shot launchd StartCalendarInterval plists (Day without Month or one-shot wake plist)
    if (base.endsWith('.plist')) {
      let xml = '';
      try { xml = readFileSync(absPath, 'utf8'); } catch { continue; }
      const match = xml.match(/<key>StartCalendarInterval<\/key>\s*(?:<array>)?\s*<dict>([\s\S]*?)<\/dict>/iu);
      if (match) {
        const block = match[1] ?? '';
        const hasDay = /<key>Day<\/key>/iu.test(block);
        const hasMonth = /<key>Month<\/key>/iu.test(block);
        const isOneShotNamed = /one[-_]?shot|at[-_]?\d{4}|wake[-_]?once/iu.test(base) || /one[-_]?shot/iu.test(xml);
        if ((hasDay && !hasMonth) || isOneShotNamed) {
          violations.push({
            file: rel,
            kind: 'one-shot-launchd-plist',
            detail: `forbidden one-shot launchd StartCalendarInterval plist '${base}' — use 'eln msg post --at <time>' instead`,
          });
        }
      }
    }
  }
  return violations;
}
