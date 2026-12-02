// SIGNAL-ATTENTION-CHANNEL (0.4.7 · 정본 C) — E4 simulation proving wake signals (idle-nudge, coach-card,
// steward-wake) travel exclusively on the panel-signal channel with 0 mail rows written, cross-source dedupe,
// unanswered-wake escalation cap, recovery after activity, and fail-closed mail-door guards.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import {
  assertNotWakeMail,
  sendAttentionSignal,
  type AttentionSource,
} from './attention-channel.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeUniverse() {
  const dir = mkdtempSync(join(tmpdir(), 'signal-attention-'));
  dirs.push(dir);
  const wakeLedgerPath = join(dir, 'wake-ledger.sqlite');
  const auditPath = join(dir, 'attention-signals.jsonl');
  const msgStore = new MsgStore(join(dir, 'msg.db'));
  const delivered: Array<{ seat: string; source: AttentionSource; cell: string; line: string }> = [];
  const escalations: Array<{ seat: string; source: AttentionSource; cell: string; count: number }> = [];
  return { dir, wakeLedgerPath, auditPath, msgStore, delivered, escalations };
}

function mailCount(store: MsgStore): number {
  return (store.db.query('SELECT COUNT(*) AS n FROM msg_messages').get() as { n: number }).n;
}

const T0 = Date.parse('2026-12-02T03:00:00.000Z');
const ONE_MIN_MS = 60_000;

describe('SIGNAL-ATTENTION-CHANNEL', () => {
  test('idle-nudge, coach-card, and steward-wake deliver via panel-signal only with 0 mail writes and cross-source dedupe', () => {
    const u = makeUniverse();
    try {
      const ports = {
        wakeLedgerPath: u.wakeLedgerPath,
        auditPath: u.auditPath,
        deliverPane: (p: { seat: string; source: AttentionSource; cell: string; line: string }) => {
          u.delivered.push(p);
          return { ok: true, transport: 'els-pane' as const, detail: 'turn started' };
        },
      };

      const first = sendAttentionSignal(
        { seat: 'HAND-1', source: 'steward-wake', cell: 'CELL-A', line: 'Check next READY cell', atMs: T0 },
        ports,
      );
      expect(first.status).toBe('sent');
      expect(first.channel).toBe('panel-signal');
      expect(first.mailWrites).toBe(0);

      // Inside the 20-min dedupe window, idle-nudge and coach-card are suppressed cleanly.
      const nudge = sendAttentionSignal(
        { seat: 'HAND-1', source: 'idle-nudge', cell: 'CELL-A', line: 'Idle nudge prompt', atMs: T0 + 5 * ONE_MIN_MS },
        ports,
      );
      const coach = sendAttentionSignal(
        { seat: 'HAND-1', source: 'coach-card', cell: 'CELL-A', line: 'Coach reminder', atMs: T0 + 10 * ONE_MIN_MS },
        ports,
      );
      expect(nudge.status).toBe('suppressed');
      expect(coach.status).toBe('suppressed');
      expect(u.delivered).toHaveLength(1);

      // After the 20-min window with activity observed, coach-card delivers on the panel channel.
      const afterWindow = sendAttentionSignal(
        {
          seat: 'HAND-1',
          source: 'coach-card',
          cell: 'CELL-B',
          line: 'Resume after window',
          atMs: T0 + 25 * ONE_MIN_MS,
          lastActivityMs: T0 + 15 * ONE_MIN_MS,
        },
        ports,
      );
      expect(afterWindow.status).toBe('sent');
      expect(u.delivered).toHaveLength(2);

      // Strictly ZERO mail rows were ever written to msg_messages.
      expect(mailCount(u.msgStore)).toBe(0);

      // Audit log captured all 4 events as structured JSONL lines.
      const auditLines = readFileSync(u.auditPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { status: string; mailWrites: number });
      expect(auditLines.map((r) => r.status)).toEqual(['sent', 'suppressed', 'suppressed', 'sent']);
      expect(auditLines.every((r) => r.mailWrites === 0)).toBe(true);
    } finally {
      u.msgStore.close();
    }
  });

  test('unanswered wakes stop at 2 and escalate once, then recover after real seat activity', () => {
    const u = makeUniverse();
    try {
      const ports = {
        wakeLedgerPath: u.wakeLedgerPath,
        auditPath: u.auditPath,
        deliverPane: (p: { seat: string; source: AttentionSource; cell: string; line: string }) => {
          u.delivered.push(p);
          return { ok: true, transport: 'panel-signal' as const, detail: 'delivered' };
        },
        onEscalate: (info: { seat: string; source: AttentionSource; cell: string; count: number }) => {
          u.escalations.push(info);
        },
      };

      const w1 = sendAttentionSignal({ seat: 'HAND-2', source: 'steward-wake', cell: 'CELL-STUCK', line: 'Wake 1', atMs: T0, lastActivityMs: T0 - ONE_MIN_MS }, ports);
      const w2 = sendAttentionSignal({ seat: 'HAND-2', source: 'idle-nudge', cell: 'CELL-STUCK', line: 'Wake 2', atMs: T0 + 25 * ONE_MIN_MS, lastActivityMs: T0 - ONE_MIN_MS }, ports);
      const w3 = sendAttentionSignal({ seat: 'HAND-2', source: 'coach-card', cell: 'CELL-STUCK', line: 'Wake 3', atMs: T0 + 50 * ONE_MIN_MS, lastActivityMs: T0 - ONE_MIN_MS }, ports);
      const w4 = sendAttentionSignal({ seat: 'HAND-2', source: 'steward-wake', cell: 'CELL-STUCK', line: 'Wake 4', atMs: T0 + 75 * ONE_MIN_MS, lastActivityMs: T0 - ONE_MIN_MS }, ports);

      expect(w1.status).toBe('sent');
      expect(w2.status).toBe('sent');
      expect(w3.status).toBe('escalated');
      if (w3.status === 'escalated') expect(w3.raised).toBe(true);
      expect(w4.status).toBe('escalated');
      if (w4.status === 'escalated') expect(w4.raised).toBe(false);
      expect(u.delivered).toHaveLength(2);
      expect(u.escalations).toHaveLength(1);
      expect(mailCount(u.msgStore)).toBe(0);

      // Once seat shows real activity after last wake, attention channel delivers again.
      const recovered = sendAttentionSignal(
        { seat: 'HAND-2', source: 'steward-wake', cell: 'CELL-STUCK', line: 'Recovered wake', atMs: T0 + 100 * ONE_MIN_MS, lastActivityMs: T0 + 90 * ONE_MIN_MS },
        ports,
      );
      expect(recovered.status).toBe('sent');
      expect(u.delivered).toHaveLength(3);
    } finally {
      u.msgStore.close();
    }
  });

  test('ops-synthetic: ten wake signals yield ten panel events and zero wake-purpose mail rows', () => {
    const u = makeUniverse();
    try {
      const sources: AttentionSource[] = ['idle-nudge', 'coach-card', 'steward-wake', 'assign-wake'];
      const results = Array.from({ length: 10 }, (_, i) => sendAttentionSignal({
        seat: `HAND-SYNTH-${i + 1}`, source: sources[i % sources.length]!, cell: `CELL-${i + 1}`,
        line: `Synthetic wake ${i + 1}`, atMs: T0 + i * ONE_MIN_MS,
      }, {
        wakeLedgerPath: u.wakeLedgerPath,
        auditPath: u.auditPath,
        deliverPane: (p) => { u.delivered.push(p); return { ok: true, transport: 'panel-signal', detail: 'synthetic wake' }; },
      }));

      expect(results.every((result) => result.status === 'sent' && result.mailWrites === 0)).toBe(true);
      expect(u.delivered).toHaveLength(10);
      expect(mailCount(u.msgStore)).toBe(0);
      const auditLines = readFileSync(u.auditPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { status: string; mailWrites: number });
      expect(auditLines).toHaveLength(10);
      expect(auditLines.every((row) => row.status === 'sent' && row.mailWrites === 0)).toBe(true);
    } finally {
      u.msgStore.close();
    }
  });

  test('fault paths: invalid source, control bytes, failed pane delivery, and wake-as-mail guard fail closed', () => {
    const u = makeUniverse();
    try {
      const failPorts = {
        wakeLedgerPath: u.wakeLedgerPath,
        auditPath: null,
        deliverPane: () => ({ ok: false, transport: 'els-pane' as const, detail: 'pane offline' }),
      };

      const failed = sendAttentionSignal({ seat: 'HAND-3', source: 'idle-nudge', line: 'Check board', atMs: T0 }, failPorts);
      expect(failed.status).toBe('failed');
      expect(failed.mailWrites).toBe(0);

      expect(() => sendAttentionSignal({ seat: 'HAND-3', source: 'random-mail' as never, line: 'hi', atMs: T0 }, failPorts))
        .toThrow('attention channel: source must be');
      expect(() => sendAttentionSignal({ seat: 'HAND-3', source: 'idle-nudge', line: 'line1\nline2', atMs: T0 }, failPorts))
        .toThrow('single line with no control characters');

      // Mail-door guard rejects wake-only sources/kinds/refs from entering msg_messages.
      expect(() => assertNotWakeMail({ source: 'idle-nudge' })).toThrow('must use panel signal, not mail');
      expect(() => assertNotWakeMail({ source: 'coach-card' })).toThrow('must use panel signal, not mail');
      expect(() => assertNotWakeMail({ kind: 'idle-nudge' })).toThrow('must use panel signal, not mail');
      expect(() => assertNotWakeMail({ refs: ['wake:steward-wake'] })).toThrow('must use panel signal, not mail');
      expect(() => assertNotWakeMail({ source: 'OP', kind: 'request', refs: ['cell:OK'] })).not.toThrow();
    } finally {
      u.msgStore.close();
    }
  });
});
