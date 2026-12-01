// MSG-SEAT-CURSOR-CLEANUP (0.4.7): unit tests verifying stale cursor cleanup never skips
// live unread mail, advances across contiguous per-id acked ranges, supports dry-run and
// per-seat scoping, and is strictly monotonic and idempotent.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from './msg-store.js';
import { cleanupSeatCursors, formatSeatCursorCleanup } from './seat-cursor-cleanup.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeStore(): MsgStore {
  const dir = mkdtempSync(join(tmpdir(), 'msg-cursor-cleanup-'));
  temps.push(dir);
  return new MsgStore(join(dir, 'messages.db'));
}

describe('MSG-SEAT-CURSOR-CLEANUP (stale seat cursor advancement)', () => {
  test('advances a stale cursor up to firstUnread - 1 across per-id acked rows without skipping unread mail', () => {
    const store = makeStore();
    try {
      const m1 = store.post({ from: 'OP', to: 'JUD', kind: 'report', body: 'r1' });
      const m2 = store.post({ from: 'OP', to: 'JUD', kind: 'report', body: 'r2' });
      const m3 = store.post({ from: 'OP', to: 'JUD', kind: 'report', body: 'r3' });
      const m4 = store.post({ from: 'OP', to: 'JUD', kind: 'request', body: 'unread-1' });
      const m5 = store.post({ from: 'OP', to: 'JUD', kind: 'request', body: 'unread-2' });

      // Simulate per-id acks leaving msg_cursors stale at 0
      store.ackMessage('JUD', m1.id, 'acked');
      store.ackMessage('JUD', m2.id, 'done');
      store.ackMessage('JUD', m3.id, 'acked');

      expect(store.getCursor('JUD')).toBe(0);
      expect(store.unreadCount('JUD')).toBe(2);

      // Dry-run does not mutate cursor
      const preview = cleanupSeatCursors(store, { seats: ['JUD'], dryRun: true });
      expect(preview.seatsAdvanced).toBe(1);
      expect(preview.rows[0]!.after).toBe(m4.id - 1);
      expect(store.getCursor('JUD')).toBe(0);
      expect(formatSeatCursorCleanup(preview)).toContain('[dry-run]');

      // Apply advances cursor to m4.id - 1 and keeps both unread messages intact
      const applied = cleanupSeatCursors(store, { seats: ['JUD'] });
      expect(applied.seatsAdvanced).toBe(1);
      expect(applied.rows[0]!.before).toBe(0);
      expect(applied.rows[0]!.after).toBe(m4.id - 1);
      expect(applied.rows[0]!.unreadRemaining).toBe(2);
      expect(store.getCursor('JUD')).toBe(m4.id - 1);
      expect(store.unreadCount('JUD')).toBe(2);

      // Re-running is idempotent
      const second = cleanupSeatCursors(store, { seats: ['JUD'] });
      expect(second.seatsAdvanced).toBe(0);
      expect(second.totalGapClosed).toBe(0);

      // Once remaining messages are acked, cursor catches up to m5.id
      store.ackMessage('JUD', m4.id, 'done');
      store.ackMessage('JUD', m5.id, 'done');
      const finalPass = cleanupSeatCursors(store, { seats: ['JUD'] });
      expect(finalPass.seatsAdvanced).toBe(1);
      expect(finalPass.rows[0]!.after).toBe(m5.id);
      expect(finalPass.rows[0]!.unreadRemaining).toBe(0);
      expect(store.getCursor('JUD')).toBe(m5.id);
      expect(store.unreadCount('JUD')).toBe(0);
    } finally {
      store.close();
    }
  });

  test('scopes cleanup to --to seat and never creates a cursor for ALL', () => {
    const store = makeStore();
    try {
      const a1 = store.post({ from: 'OP', to: 'TC', kind: 'report', body: 'tc-1' });
      const b1 = store.post({ from: 'OP', to: 'DSP', kind: 'report', body: 'dsp-1' });
      store.post({ from: 'OP', to: 'ALL', kind: 'notice', body: 'broadcast' });
      store.ackMessage('TC', a1.id, 'done');
      store.ackMessage('DSP', b1.id, 'done');

      const onlyTc = cleanupSeatCursors(store, { seats: ['TC'] });
      expect(onlyTc.rows.map((r) => r.seat)).toEqual(['TC']);
      expect(store.getCursor('DSP')).toBe(0);

      const allSeats = cleanupSeatCursors(store);
      expect(allSeats.rows.some((r) => r.seat === 'ALL')).toBe(false);
    } finally {
      store.close();
    }
  });
});
