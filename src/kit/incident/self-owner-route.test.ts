import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultMsgStorePath } from '../../msg/msg-path.js';
import { MsgStore } from '../../msg/msg-store.js';
import { readSeatBell, seatBellPath } from '../../msg/seat-bell.js';
import { loadIncidentPolicy, raise, raiseAll, readIncidents, tick } from './index.js';
import { liveIncidentIo, postIncidentMail } from './live.js';

const t0 = new Date('2026-12-13T12:00:00.000Z');

describe('INCIDENT-SELF-OWNER-ROUTE: detector == owner routes to ledger + bell instead of self-mail', () => {
  test('GUARDIAN self-owned incident writes ledger row and rings bell with 0 GUARDIAN->GUARDIAN mails, while climbing to OP on timeout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'incident-self-owner-'));
    const dbPath = defaultMsgStorePath(dir);
    const store = new MsgStore(dbPath);
    try {
      const io = liveIncidentIo(dir, (key, to, body, meta) =>
        postIncidentMail(store, { from: 'GUARDIAN', key, to, body, ...(meta ? { meta } : {}) }).id,
      )!;
      expect(io).not.toBeNull();

      const res = raise(io, {
        key: 'hq-swap-94',
        owner: 'GUARDIAN',
        coordinator: 'TC',
        by: 'GUARDIAN',
        severity: 'P1',
        detail: 'HQ swap usage is 94 percent',
        actionRequired: true,
      }, t0);
      expect(res.outcome).toBe('opened');
      expect(res.notices).toHaveLength(1);
      expect(res.notices[0]?.kind).toBe('bell');
      expect(res.notices[0]?.to).toBe('GUARDIAN');
      expect(readIncidents(io)).toHaveLength(1);
      expect(store.list('GUARDIAN', 0, 100, { includeAcked: true })).toHaveLength(0);
      expect(readSeatBell(seatBellPath(dbPath, 'GUARDIAN'))).not.toBeNull();

      // Repeat detection merges without sending mail
      const merged = raise(io, {
        key: 'hq-swap-94',
        owner: 'GUARDIAN',
        coordinator: 'TC',
        by: 'GUARDIAN',
        severity: 'P1',
        detail: 'HQ swap usage is 94 percent',
      }, new Date(t0.getTime() + 60_000));
      expect(merged.outcome).toBe('merged');
      expect(merged.notices).toHaveLength(0);
      expect(store.list('GUARDIAN', 0, 100, { includeAcked: true })).toHaveLength(0);

      // Timeout still escalates to coordinator TC via mail
      const climbed = tick(io, new Date(t0.getTime() + 61 * 60_000));
      expect(climbed.climbed).toEqual(['hq-swap-94→TC']);
      expect(climbed.notices[0]?.kind).toBe('mail');
      expect(store.list('TC', 0, 100, { includeAcked: true })).toHaveLength(1);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('self-owner delivery is a bell, not a mail, with crown decision filtering present', () => {
    const dir = mkdtempSync(join(tmpdir(), 'incident-self-crown-'));
    try {
      const received: string[] = [];
      const io = { stateRoot: dir, policy: loadIncidentPolicy().policy!, crownDecides: () => false,
        notify: (notice: { kind: string }) => { received.push(notice.kind); } };
      const result = raise(io, { key: 'self-crown-filter', owner: 'GUARDIAN', by: 'GUARDIAN', detail: 'self' }, t0);
      expect(result.notices.map(n => n.kind)).toEqual(['bell']);
      expect(received).toEqual(['bell']);
      expect(readIncidents(io)).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('self-owned readback and unmeasured incidents still deliver mail', () => {
    const dir = mkdtempSync(join(tmpdir(), 'incident-self-readback-'));
    try {
      const received: string[] = [];
      const io = { stateRoot: dir, policy: loadIncidentPolicy().policy!,
        notify: (notice: { kind: string }) => { received.push(notice.kind); } };
      const results = ['readback:self', 'unmeasured:self'].map(key =>
        raise(io, { key, owner: 'GUARDIAN', by: 'GUARDIAN', detail: 'needs attention' }, t0));
      expect(results.map(result => result.notices[0]?.kind)).toEqual(['mail', 'mail']);
      expect(received).toEqual(['mail', 'mail']);
      expect(readIncidents(io)).toHaveLength(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('owner != detector still sends mail to owner, and failed bell stays pending for retry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'incident-self-owner-edges-'));
    const dbPath = defaultMsgStorePath(dir);
    const store = new MsgStore(dbPath);
    try {
      let allowBell = false;
      const io = liveIncidentIo(dir, (key, to, body, meta) =>
        postIncidentMail(store, { from: 'GUARDIAN', key, to, body, ...(meta ? { meta } : {}) }).id,
      { bell: () => (allowBell ? undefined : false) })!;

      // Non-self-owned incident still sends mail
      const mailRes = raise(io, {
        key: 'external-dsp',
        owner: 'DSP',
        coordinator: 'TC',
        by: 'GUARDIAN',
        detail: 'DSP action needed',
      }, t0);
      expect(mailRes.notices[0]?.kind).toBe('mail');
      expect(store.list('DSP', 0, 100, { includeAcked: true })).toHaveLength(1);

      // Failed bell keeps pendingNotices and retries on tick
      const bellFail = raise(io, {
        key: 'self-retry',
        owner: 'guardian',
        by: 'GUARDIAN',
        detail: 'case-insensitive self-owned',
      }, t0);
      expect(bellFail.notices[0]?.kind).toBe('bell');
      expect(readIncidents(io).find(i => i.key === 'self-retry')?.meta.pendingNotices).toHaveLength(1);

      allowBell = true;
      tick(io, new Date(t0.getTime() + 1000));
      expect(readIncidents(io).find(i => i.key === 'self-retry')?.meta.pendingNotices).toEqual([]);

      // Batch raiseAll also routes self-owned to bell and non-self-owned to mail
      const policy = loadIncidentPolicy().policy!;
      const batch = raiseAll({ stateRoot: dir, policy }, [
        { key: 'batch-self', owner: 'GUARDIAN', by: 'GUARDIAN', detail: 'self' },
        { key: 'batch-other', owner: 'DSP', by: 'GUARDIAN', detail: 'other' },
      ], t0);
      expect(batch.map(r => r.notices[0]?.kind)).toEqual(['bell', 'mail']);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
