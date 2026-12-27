// MAIL-READ-BY-RECIPIENT — Reading one seat's mail does not walk every seat's mail
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHqMailStreamServer, createSharedBellHub, HQ_MAIL_STREAM_PATH, HQ_MAIL_STREAM_STATS_PATH } from '../../../kit/remote-hand/hq-mail-stream.js';
import { liveHqMailPolicy } from '../../../kit/remote-hand/hq-mail-policy.js';
import { readHqSeatMail } from '../../../kit/remote-hand/hq-mail-rest.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { seatBellDir } from '../../../msg/seat-bell.js';
import type { SeatMailMessageRead } from '../../../tui/seat-message-receipts.js';
import type { SimWorldScenario } from '../types.js';

const SEAT_COUNT = 30;
const OTHER_SEAT_COUNT = 40;
const LARGE_MAILBOX_OTHER_ROWS = 10_000;

function seedLargeMailbox(msgPath: string, seed: number): void {
  const store = new MsgStore(msgPath);
  try {
    store.db.transaction(() => {
      const mail = store.db.query('INSERT INTO msg_messages(sender, recipient, body, kind, created_at) VALUES (?, ?, ?, ?, ?)');
      const receipt = store.db.query("INSERT INTO msg_receipts(message_id, recipient, state, at, source) VALUES (?, ?, 'seen', ?, 'plan')");
      const at = '2026-12-24T00:00:00.000Z';
      const totalOther = LARGE_MAILBOX_OTHER_ROWS + (seed % 5) * 100;
      for (let i = 0; i < totalOther; i++) {
        const seat = `OTHER-${i % OTHER_SEAT_COUNT}`;
        const id = Number(mail.run('COS', seat, `noise-${i}`, 'note', at).lastInsertRowid);
        if (i % 2 === 0) receipt.run(id, seat, at);
      }

      // E1: own mail, everyone mail, self-sent ALL mail, already-seen mail, pre-join and post-join group mail.
      mail.run('COS', 'HAND-90', 'for the seat', 'note', at);
      mail.run('COS', 'ALL', 'for everyone', 'note', at);
      mail.run('HAND-90', 'ALL', 'its own, not shown', 'note', at);
      const seenId = Number(mail.run('COS', 'HAND-90', 'already seen', 'note', at).lastInsertRowid);
      receipt.run(seenId, 'HAND-90', at);
      const early = Number(mail.run('COS', 'TEAM', 'before it joined', 'note', at).lastInsertRowid);
      store.db.query('INSERT INTO msg_groups(address) VALUES (?)').run('TEAM');
      store.db.query('INSERT INTO msg_group_memberships(address, seat, joined_after_id) VALUES (?, ?, ?)').run('TEAM', 'HAND-90', early);
      mail.run('COS', 'TEAM', 'for its group', 'note', at);

      // U1: one unread message for each of the 30 streaming seats.
      for (let s = 1; s <= SEAT_COUNT; s++) {
        const seat = `SEAT-${String(s).padStart(2, '0')}`;
        mail.run('COS', seat, `hello-${seat}`, 'note', at);
      }
    })();
  } finally {
    store.close();
  }
}

async function readFirstSseEvent(stream: ReadableStream<Uint8Array>): Promise<{ event: string; data: unknown; cancel: () => Promise<void> }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (!buf.includes('\n\n')) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
  }
  const frame = buf.split('\n\n')[0] ?? '';
  const eventLine = frame.split('\n').find((line) => line.startsWith('event: ')) ?? '';
  const dataLine = frame.split('\n').find((line) => line.startsWith('data: ')) ?? '';
  return {
    event: eventLine.slice('event: '.length).trim(),
    data: JSON.parse(dataLine.slice('data: '.length)),
    cancel: () => reader.cancel(),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIL-READ-BY-RECIPIENT',
    title: "Reading one seat's mail does not walk every seat's mail",
    async run(ctx) {
      const msgDir = join(ctx.universeRoot, 'msg');
      mkdirSync(msgDir, { recursive: true });
      const msgPath = join(msgDir, 'messages.db');
      seedLargeMailbox(msgPath, ctx.seed);

      const hub = createSharedBellHub(seatBellDir(msgPath));
      const streamServer = createHqMailStreamServer({
        read: (seat) => readHqSeatMail(seat, 0, msgPath),
        watchBell: (seat, onRing) => hub.subscribe(seat, onRing),
        policy: liveHqMailPolicy,
      });

      const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: (req) => {
          const { pathname } = new URL(req.url);
          if (pathname === HQ_MAIL_STREAM_STATS_PATH) return Response.json(streamServer.stats());
          if (pathname === HQ_MAIL_STREAM_PATH) return streamServer.handle(req);
          return new Response('not found', { status: 404 });
        },
      });
      const base = `http://127.0.0.1:${server.port}`;
      const cancels: Array<() => Promise<void>> = [];

      try {
        // C1 + E1: Spy on SQLite queries during the shipped stream read for HAND-90.
        const origQuery = Database.prototype.query;
        const seenSql: string[] = [];
        Database.prototype.query = function (this: Database, sql: string) {
          seenSql.push(sql);
          return origQuery.call(this, sql) as never;
        };

        let hand90Inbox: SeatMailMessageRead;
        try {
          const res = await fetch(`${base}${HQ_MAIL_STREAM_PATH}?seat=HAND-90`);
          assert.equal(res.status, 200);
          assert.ok(res.body, 'stream response must have a body');
          const frame = await readFirstSseEvent(res.body);
          cancels.push(frame.cancel);
          assert.equal(frame.event, 'inbox');
          hand90Inbox = frame.data as SeatMailMessageRead;
          await frame.cancel();
        } finally {
          Database.prototype.query = origQuery;
        }

        // E1: Everyone, group, own, and already-seen mail preservation.
        const bodies = hand90Inbox.messages.map((m) => (m as { body?: string }).body);
        assert.deepEqual(bodies, ['for the seat', 'for everyone', 'for its group']);
        ctx.recorder.event('e1-delivery', { count: bodies.length, bodies });

        // C1: Query plan must use recipient indexes and never walk other seats' mail/receipts.
        const db = new Database(msgPath, { readonly: true });
        try {
          const planFor = (needle: string): string => {
            const sql = [...new Set(seenSql)].find((one) => one.includes(needle));
            assert.ok(sql, `expected SQL containing ${needle}`);
            const params = Array(sql.split('?').length - 1).fill(0);
            const rows = db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>;
            return rows.map((r) => r.detail).join('\n');
          };
          const receiptsPlan = planFor('SELECT DISTINCT message_id FROM msg_receipts');
          const mailPlan = planFor('SELECT m.id, m.sender, m.recipient, m.body');
          assert.match(receiptsPlan, /idx_msg_receipts_recipient \(recipient=\? AND message_id>\?\)/);
          assert.match(mailPlan, /idx_msg_messages_recipient_id \(recipient=\? AND id>\?\)/);
          assert.doesNotMatch(mailPlan, /INTEGER PRIMARY KEY \(rowid>\?\)/);
          ctx.recorder.event('c1-query-plan', { receiptsIndexed: true, mailIndexed: true });
        } finally {
          db.close();
        }

        // U1: Thirty seats open their mail streams at once on a large mailbox and the daemon keeps answering.
        const started = performance.now();
        const streamPromises = Array.from({ length: SEAT_COUNT }, async (_, idx) => {
          const seat = `SEAT-${String(idx + 1).padStart(2, '0')}`;
          const res = await fetch(`${base}${HQ_MAIL_STREAM_PATH}?seat=${seat}`);
          assert.equal(res.status, 200);
          assert.ok(res.body);
          const frame = await readFirstSseEvent(res.body);
          cancels.push(frame.cancel);
          assert.equal(frame.event, 'inbox');
          const read = frame.data as SeatMailMessageRead;
          assert.deepEqual(
            read.messages.map((m) => (m as { body?: string }).body),
            ['for everyone', 'its own, not shown', `hello-${seat}`],
          );
          return frame;
        });

        // Probe the daemon's stats endpoint concurrently while streams are opening.
        const statsRes = await fetch(`${base}${HQ_MAIL_STREAM_STATS_PATH}`);
        assert.equal(statsRes.status, 200);
        const statsBody = await statsRes.json() as { open: number; opened: number; frames: number; readFailures: number };
        assert.equal(statsBody.readFailures, 0);

        const openedFrames = await Promise.all(streamPromises);
        const elapsedMs = Math.round(performance.now() - started);
        assert.equal(openedFrames.length, SEAT_COUNT);
        assert.ok(elapsedMs < 5_000, `30 concurrent streams took ${elapsedMs}ms (expected < 5000ms)`);

        const afterStatsRes = await fetch(`${base}${HQ_MAIL_STREAM_STATS_PATH}`);
        assert.equal(afterStatsRes.status, 200);
        const afterStats = await afterStatsRes.json() as { open: number; opened: number; frames: number; readFailures: number };
        assert.equal(afterStats.opened, SEAT_COUNT + 1);
        assert.equal(afterStats.readFailures, 0);

        ctx.recorder.event('u1-thirty-streams', { seats: SEAT_COUNT, elapsedMs, opened: afterStats.opened });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, timeMs: elapsedMs });
        return { ok: true };
      } finally {
        await Promise.allSettled(cancels.map((cancel) => cancel()));
        server.stop(true);
      }
    },
  },
];
