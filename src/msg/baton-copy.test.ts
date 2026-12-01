// ELS-HQ-ACTING-BATON ③ (seat-state/OP/orders/OP-ACTING-BATON-1123.md):
// Verifies OP-bound mail, approval requests, and alerts are copied to the acting seat while the baton is live,
// originals remain intact in OP's inbox, anti-echo/anti-loop/dedupe/attemptToken invariants hold,
// and missing/corrupt/expired baton.json fails soft without copying.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BATON_COPY_REF_PREFIX, buildBatonCopyEnvelope, readActiveBatonFile } from './baton-copy.js';
import { MsgStore } from './msg-store.js';

function writeBaton(dir: string, payload: unknown): void {
  writeFileSync(join(dir, 'baton.json'), JSON.stringify(payload), 'utf8');
}

describe('ELS-HQ-ACTING-BATON ③: baton-copy + MsgStore OP mail copy routing', () => {
  const BASE_NOW_MS = 1_800_000_000_000;
  const THIRTY_MIN_MS = 30 * 60_000;

  test('readActiveBatonFile validates schema, expiry, and fails soft on bad files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'baton-copy-unit-'));
    try {
      const nowMs = BASE_NOW_MS;
      const expiryIso = new Date(nowMs + THIRTY_MIN_MS).toISOString();
      expect(readActiveBatonFile(dir, nowMs)).toBeNull();

      writeBaton(dir, {
        owner: 'OP',
        acting: 'TC',
        reason: 'OP restart',
        expiresAt: expiryIso,
      });
      expect(readActiveBatonFile(dir, nowMs)).toEqual({
        owner: 'OP',
        acting: 'TC',
        reason: 'OP restart',
        expiresAt: expiryIso,
      });
      // Exact expiry timestamp or later → inactive
      expect(readActiveBatonFile(dir, nowMs + THIRTY_MIN_MS)).toBeNull();
      expect(readActiveBatonFile(dir, Number.NaN)).toBeNull();

      // Rejects non-OP owner, self-acting, multiline reason, invalid JSON
      writeBaton(dir, { owner: 'TC', acting: 'JUD', reason: 'nope', expiresAt: expiryIso });
      expect(readActiveBatonFile(dir, nowMs)).toBeNull();
      writeBaton(dir, { owner: 'OP', acting: 'OP', reason: 'self', expiresAt: expiryIso });
      expect(readActiveBatonFile(dir, nowMs)).toBeNull();
      writeBaton(dir, { owner: 'OP', acting: 'TC', reason: 'line1\nline2', expiresAt: expiryIso });
      expect(readActiveBatonFile(dir, nowMs)).toBeNull();
      writeFileSync(join(dir, 'baton.json'), '{broken', 'utf8');
      expect(readActiveBatonFile(dir, nowMs)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('buildBatonCopyEnvelope preserves metadata and guards against echo/loop/non-owner', () => {
    const baton = { owner: 'OP', acting: 'TC', reason: 'restart', expiresAt: new Date(BASE_NOW_MS + THIRTY_MIN_MS).toISOString() };
    expect(buildBatonCopyEnvelope({ id: 7, from: 'DSP', to: 'JUD', body: 'hi' }, baton)).toBeNull();
    expect(buildBatonCopyEnvelope({ id: 8, from: 'TC', to: 'OP', body: 'handoff' }, baton)).toBeNull();
    expect(buildBatonCopyEnvelope({
      id: 9,
      from: 'DSP',
      to: 'OP',
      body: 'already copied',
      refs: [`${BATON_COPY_REF_PREFIX}5`],
    }, baton)).toBeNull();

    const copy = buildBatonCopyEnvelope({
      id: 42,
      from: 'DSP',
      to: 'OP',
      body: 'release approval needed',
      kind: 'alert',
      needsAck: true,
      priority: 1,
      refs: ['PR#1234'],
    }, baton);
    expect(copy).not.toBeNull();
    expect(copy?.from).toBe('DSP');
    expect(copy?.to).toBe('TC');
    expect(copy?.replyTo).toBe(42);
    expect(copy?.kind).toBe('alert');
    expect(copy?.needsAck).toBe(true);
    expect(copy?.priority).toBe(1);
    expect(copy?.body).toContain('[OP 대행 사본 · 원문 #42 → OP]');
    expect(copy?.body).toContain('release approval needed');
    expect(copy?.refs).toContain(`${BATON_COPY_REF_PREFIX}42`);
    expect(copy?.refs).toContain('PR#1234');
  });

  test('MsgStore copies OP mail/approvals/alerts to acting seat while preserving OP originals', () => {
    const root = mkdtempSync(join(tmpdir(), 'baton-copy-store-'));
    let nowMs = BASE_NOW_MS;
    const store = new MsgStore(join(root, 'messages.db'), {
      now: () => new Date(nowMs),
      batonDir: root,
    });
    try {
      // 1. No baton yet → OP mail stays in OP only
      store.post({ from: 'DSP', to: 'OP', body: 'before baton' });
      expect(store.list('OP')).toHaveLength(1);
      expect(store.list('TC')).toHaveLength(0);

      // 2. Baton active OP → TC
      writeBaton(root, {
        owner: 'OP',
        acting: 'TC',
        reason: 'OP restart',
        expiresAt: new Date(BASE_NOW_MS + THIRTY_MIN_MS).toISOString(),
      });

      const normal = store.post({ from: 'DSP', to: 'OP', body: 'normal report', refs: ['cell:A'] }, { dedupe: true, attemptToken: 'tok-normal-1' });
      const approval = store.post({ from: 'JUD', to: 'OP', body: 'please approve merge', kind: 'request', needsAck: true, priority: 1 });
      const alert = store.post({ from: 'RES', to: 'OP', body: 'disk threshold warning', kind: 'alert', needsAck: true, priority: 1 });
      const idem = store.postIdempotent('req-baton-1', { from: 'LAND', to: 'OP', body: 'idempotent report' });

      // Dedupe repeat must NOT produce a second copy to TC
      const repeat = store.post({ from: 'DSP', to: 'OP', body: 'normal report', refs: ['cell:A'] }, { dedupe: true });
      expect(repeat.id).toBe(normal.id);
      // Idempotent repeat must NOT produce a second copy to TC
      const idemRepeat = store.postIdempotent('req-baton-1', { from: 'LAND', to: 'OP', body: 'idempotent report' });
      expect(idemRepeat.id).toBe(idem.id);
      // Attempt token lookup must still return the ORIGINAL OP row, never the TC copy
      expect(store.findPostByAttempt('tok-normal-1')?.id).toBe(normal.id);

      // Anti-echo: TC → OP must stay in OP only
      store.post({ from: 'TC', to: 'OP', body: 'acting status update' });

      const opInbox = store.list('OP');
      const tcInbox = store.list('TC');
      expect(opInbox.map(m => m.body)).toEqual([
        'before baton',
        'normal report',
        'please approve merge',
        'disk threshold warning',
        'idempotent report',
        'acting status update',
      ]);
      expect(tcInbox).toHaveLength(4);
      expect(tcInbox[0]?.replyTo).toBe(normal.id);
      expect(tcInbox[0]?.body).toContain(`[OP 대행 사본 · 원문 #${normal.id} → OP] normal report`);
      expect(tcInbox[1]?.replyTo).toBe(approval.id);
      expect(tcInbox[1]?.needsAck).toBe(true);
      expect(tcInbox[1]?.kind).toBe('request');
      expect(tcInbox[2]?.replyTo).toBe(alert.id);
      expect(tcInbox[2]?.kind).toBe('alert');
      expect(tcInbox[2]?.needsAck).toBe(true);
      expect(tcInbox[3]?.replyTo).toBe(idem.id);
      expect(tcInbox[3]?.body).toContain('idempotent report');

      // 3. Advance clock past expiry → OP mail is no longer copied to TC
      nowMs = BASE_NOW_MS + THIRTY_MIN_MS + 60_000;
      store.post({ from: 'DSP', to: 'OP', body: 'after expiry' });
      expect(store.list('OP')).toHaveLength(7);
      expect(store.list('TC')).toHaveLength(4);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
