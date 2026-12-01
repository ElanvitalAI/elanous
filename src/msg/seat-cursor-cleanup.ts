// MSG-SEAT-CURSOR-CLEANUP (0.4.7):
// Standalone seat cursor cleanup separated from MSG-LEDGER-RETENTION-INDEX.
// Safely advances stale `msg_cursors.last_id` rows across already-acked/read message runs
// while guaranteeing:
//   1. Never skips any live unread message (`after <= firstUnread - 1` whenever unread > 0)
//   2. Catches stale cursors up to `MAX(id)` when 0 unread remain (e.g. after per-id acks)
//   3. Strictly monotonic (never moves a cursor backward), idempotent, and skips `ALL` topic
import { MsgStore, unreadArmsOn } from './msg-store.js';

export interface SeatCursorCleanupOptions {
  /** Restrict cleanup to specific recipient seats (default: all seats in msg_cursors ∪ msg_messages). */
  readonly seats?: readonly string[];
  /** Compute plan without writing to `msg_cursors`. */
  readonly dryRun?: boolean;
}

export interface SeatCursorCleanupRow {
  readonly seat: string;
  readonly before: number;
  readonly after: number;
  readonly advanced: boolean;
  readonly gapClosed: number;
  readonly unreadRemaining: number;
  readonly firstUnread: number | null;
}

export interface SeatCursorCleanupOutcome {
  readonly dryRun: boolean;
  readonly seatsScanned: number;
  readonly seatsAdvanced: number;
  readonly totalGapClosed: number;
  readonly rows: readonly SeatCursorCleanupRow[];
}

/**
 * Advance stale seat cursors safely without ever skipping live unread mail.
 */
export function cleanupSeatCursors(
  store: MsgStore,
  options: SeatCursorCleanupOptions = {},
): SeatCursorCleanupOutcome {
  const dryRun = options.dryRun === true;
  const db = store.db;

  return db.transaction((): SeatCursorCleanupOutcome => {
    let targetSeats: string[];
    if (options.seats && options.seats.length > 0) {
      targetSeats = [...new Set(options.seats.map((s) => s.trim()).filter((s) => s && s !== 'ALL'))].sort();
    } else {
      const fromCursors = (db.query("SELECT DISTINCT recipient FROM msg_cursors WHERE recipient != 'ALL'").all() as Array<{ recipient: string }>)
        .map((r) => r.recipient);
      const fromMessages = (db.query("SELECT DISTINCT recipient FROM msg_messages WHERE recipient != 'ALL'").all() as Array<{ recipient: string }>)
        .map((r) => r.recipient);
      targetSeats = [...new Set([...fromCursors, ...fromMessages])].filter((s) => s && s !== 'ALL').sort();
    }

    const rows: SeatCursorCleanupRow[] = [];
    let seatsAdvanced = 0;
    let totalGapClosed = 0;

    for (const seat of targetSeats) {
      const cursorRow = db.query('SELECT last_id FROM msg_cursors WHERE recipient = ?').get(seat) as { last_id: number } | null;
      const before = cursorRow?.last_id ?? 0;

      const arms = unreadArmsOn(db, seat);
      const unreadStat = db.query(`SELECT MIN(id) AS min_id, COUNT(*) AS cnt FROM (${arms.sql})`)
        .get(...arms.params) as { min_id: number | null; cnt: number };
      const firstUnread = unreadStat.min_id;
      const unreadRemaining = unreadStat.cnt;

      let target = before;
      if (firstUnread !== null) {
        // Never advance past the earliest live unread message
        target = Math.max(before, firstUnread - 1);
      } else {
        // 0 unread remain for this seat -> catch cursor up to the highest message visible to this seat
        const maxRow = db.query("SELECT MAX(id) AS max_id FROM msg_messages WHERE recipient = ? OR recipient = 'ALL'")
          .get(seat) as { max_id: number | null };
        const maxId = maxRow?.max_id ?? before;
        target = Math.max(before, maxId);
      }

      const advanced = target > before;
      const gapClosed = target - before;

      if (advanced && !dryRun) {
        db.query(
          `INSERT INTO msg_cursors(recipient, last_id) VALUES (?, ?)
           ON CONFLICT(recipient) DO UPDATE SET last_id = excluded.last_id
           WHERE excluded.last_id > msg_cursors.last_id`,
        ).run(seat, target);
      }

      if (advanced) {
        seatsAdvanced += 1;
        totalGapClosed += gapClosed;
      }

      rows.push({
        seat,
        before,
        after: target,
        advanced,
        gapClosed,
        unreadRemaining,
        firstUnread,
      });
    }

    return {
      dryRun,
      seatsScanned: rows.length,
      seatsAdvanced,
      totalGapClosed,
      rows,
    };
  }).immediate();
}

export function formatSeatCursorCleanup(outcome: SeatCursorCleanupOutcome): string {
  const prefix = outcome.dryRun ? '[dry-run] ' : '';
  const head = `${prefix}cursor-cleanup: scanned ${outcome.seatsScanned} seat(s) · advanced ${outcome.seatsAdvanced} · gap closed ${outcome.totalGapClosed}`;
  const moved = outcome.rows.filter((r) => r.advanced);
  if (moved.length === 0) return head;
  return [
    head,
    ...moved.map((r) => `  ${r.seat}: ${r.before} -> ${r.after} (unread=${r.unreadRemaining})`),
  ].join('\n');
}
