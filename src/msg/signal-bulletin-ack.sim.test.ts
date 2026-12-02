// SIGNAL-BULLETIN-ACK (0.4.7 · 정본 E) — E4 simulation proving 1:N directive = 1 announce row + per-seat ack ledger
// with zero N-DM fanout, zero reply mail storms, monotonic ack progression, and fail-closed error paths.
import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerAnnounceCommands } from '../cli/announce-cli.js';
import { announceStatus } from './announce-status.js';
import {
  ackBulletin,
  isBulletinTarget,
  postBulletin,
  readBulletinAckLedger,
} from './bulletin-ack.js';
import { MsgStore } from './msg-store.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function openTempStore(): { store: MsgStore; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'signal-bulletin-ack-'));
  dirs.push(dir);
  const dbPath = join(dir, 'msg.db');
  return { store: new MsgStore(dbPath), dbPath };
}

function messageRowCount(store: MsgStore): number {
  return (store.db.query('SELECT COUNT(*) AS n FROM msg_messages').get() as { n: number }).n;
}

describe('SIGNAL-BULLETIN-ACK', () => {
  test('1:N bulletin to 6 seats writes exactly 1 announce row and acks update ledger with 0 reply mails', () => {
    const { store } = openTempStore();
    try {
      const targets = ['TC', 'MK', 'UX', 'JUD', 'HAND-1', 'HAND-2'];
      const t0 = new Date('2026-12-02T01:00:00.000Z');
      const posted = postBulletin(store, {
        from: 'OP',
        body: 'Cutover rule: pregate before reporting done',
        targets,
        scope: 'federation',
        announceId: 'ann-sim-1n',
        now: t0,
      });

      expect(posted.created).toBe(true);
      expect(posted.announceId).toBe('ann-sim-1n');
      expect(posted.message.kind).toBe('announce');
      expect(posted.message.to).toBe('ALL');
      expect(posted.message.needsAck).toBe(false);
      expect(posted.targets).toEqual(targets);
      // 1:N directive creates 1 message row, never 6 DM rows.
      expect(messageRowCount(store)).toBe(1);

      // Repeating the same announceId is idempotent (still 1 message row).
      const repeat = postBulletin(store, {
        from: 'OP',
        body: 'Cutover rule: pregate before reporting done',
        targets,
        scope: 'federation',
        announceId: 'ann-sim-1n',
        now: t0,
      });
      expect(repeat.created).toBe(false);
      expect(repeat.message.id).toBe(posted.message.id);
      expect(messageRowCount(store)).toBe(1);

      // Target filter matches only listed seats.
      expect(isBulletinTarget(posted.message.refs, 'TC')).toBe(true);
      expect(isBulletinTarget(posted.message.refs, 'HAND-99')).toBe(false);

      // Monotonic ack progression across seats without creating any reply mail rows.
      ackBulletin(store, { announceId: 'ann-sim-1n', seat: 'TC', state: 'delivered', now: new Date('2026-12-02T01:01:00.000Z') });
      ackBulletin(store, { announceId: 'ann-sim-1n', seat: 'TC', state: 'applied', applyLine: '적용: pregate receipt required', now: new Date('2026-12-02T01:02:00.000Z') });
      // Out-of-order lower state (`seen`) never regresses `applied`.
      const regressed = ackBulletin(store, { announceId: 'ann-sim-1n', seat: 'TC', state: 'seen', now: new Date('2026-12-02T01:03:00.000Z') });
      expect(regressed.state).toBe('applied');
      expect(regressed.updated).toBe(false);

      for (const seat of ['MK', 'UX', 'JUD', 'HAND-1']) {
        ackBulletin(store, { announceId: 'ann-sim-1n', seat, state: 'acked', now: new Date('2026-12-02T01:04:00.000Z') });
      }
      ackBulletin(store, { announceId: 'ann-sim-1n', seat: 'HAND-2', state: 'seen', now: new Date('2026-12-02T01:04:00.000Z') });

      // Zero reply mail rows were written to msg_messages.
      expect(messageRowCount(store)).toBe(1);

      const mid = readBulletinAckLedger(store.db, 'ann-sim-1n')!;
      expect(mid.counts).toEqual({ pending: 0, delivered: 0, seen: 1, acked: 4, applied: 1 });
      expect(mid.pendingSeats).toEqual(['HAND-2']);
      expect(mid.allAcked).toBe(false);

      // Final seat acks → allAcked becomes true.
      ackBulletin(store, { announceId: 'ann-sim-1n', seat: 'HAND-2', state: 'acked', now: new Date('2026-12-02T01:05:00.000Z') });
      const done = readBulletinAckLedger(store.db, 'ann-sim-1n')!;
      expect(done.allAcked).toBe(true);
      expect(done.pendingSeats).toEqual([]);
      expect(done.ackedSeats).toEqual(['HAND-1', 'HAND-2', 'JUD', 'MK', 'TC', 'UX']);
      expect(messageRowCount(store)).toBe(1);

      // Announce status reflects L3 applied for TC and L2 acked for the rest.
      const status = announceStatus(store.db, 'ann-sim-1n', {
        tierOf: (seat) => (seat === 'OP' ? 'OP' : ['TC', 'MK', 'UX', 'JUD'].includes(seat) ? 'coordinators' : 'hands'),
      })!;
      expect(status.totals).toEqual({ L0: 0, L1: 0, L2: 5, L3: 1, L4: 0, L5: 0 });
    } finally {
      store.close();
    }
  });

  test('CLI round-trip (announce post -> announce ack -> announce ledger) and fail-closed validation', async () => {
    const { store, dbPath } = openTempStore();
    store.close();
    const stdout: string[] = [];
    const stderr: string[] = [];
    const exits: number[] = [];
    const seats = [
      { id: 'OP', title: 'op', role: 'coordinator' },
      { id: 'TC', title: 'tc', role: 'coordinator' },
      { id: 'MK', title: 'mk', role: 'coordinator' },
      { id: 'HAND-1', title: 'hand 1' },
    ];
    const run = async (argv: string[]) => {
      const program = new Command();
      registerAnnounceCommands(program, {
        openStore: () => new MsgStore(dbPath),
        seats: () => seats,
        out: { log: (l) => stdout.push(l), error: (l) => stderr.push(l) },
        setExitCode: (code) => exits.push(code),
        now: () => new Date('2026-12-02T02:00:00.000Z'),
      });
      await program.parseAsync(argv, { from: 'user' });
    };

    await run(['announce', 'post', '--from', 'OP', '--to', 'TC,MK,HAND-1', '--id', 'ann-cli-1', '--json', 'Use one bulletin for 1:N']);
    expect(exits).toEqual([]);
    const postJson = JSON.parse(stdout.pop()!) as { announceId: string; targets: string[]; created: boolean };
    expect(postJson.announceId).toBe('ann-cli-1');
    expect(postJson.targets).toEqual(['TC', 'MK', 'HAND-1']);
    expect(postJson.created).toBe(true);

    await run(['announce', 'ack', 'ann-cli-1', '--as', 'TC', '--apply', '적용: bulletin only', '--json']);
    await run(['announce', 'ack', 'ann-cli-1', '--as', 'MK', '--json']);
    await run(['announce', 'ledger', 'latest', '--json']);
    const ledgerJson = JSON.parse(stdout.pop()!) as { announceId: string; pendingSeats: string[]; ackedSeats: string[]; allAcked: boolean };
    expect(ledgerJson.announceId).toBe('ann-cli-1');
    expect(ledgerJson.ackedSeats).toEqual(['MK', 'TC']);
    expect(ledgerJson.pendingSeats).toEqual(['HAND-1']);
    expect(ledgerJson.allAcked).toBe(false);

    // Fault paths: unknown announceId fails closed with exit 1; invalid state fails closed.
    await run(['announce', 'ack', 'ann-does-not-exist', '--as', 'TC']);
    expect(exits).toEqual([1]);
    expect(stderr.at(-1)).toContain('unknown announce ann-does-not-exist');

    const checkStore = new MsgStore(dbPath);
    try {
      expect(messageRowCount(checkStore)).toBe(1);
      expect(() => ackBulletin(checkStore, { announceId: 'ann-cli-1', seat: 'TC', state: 'bogus' as never }))
        .toThrow('bulletin ack state must be delivered | seen | acked | applied');
      expect(() => postBulletin(checkStore, { from: 'OP', body: '   ', targets: ['TC'] }))
        .toThrow('body must be non-empty');
    } finally {
      checkStore.close();
    }
  });
});
