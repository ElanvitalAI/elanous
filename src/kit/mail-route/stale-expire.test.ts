import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyAgentState } from '../../loop-agent/memory.js';
import { readGraphBody } from '../../loop-agent/v3/graph-body.js';
import { MsgStore } from '../../msg/msg-store.js';
import {
  checklistCellProgress,
  createStaleExpireAgentBody,
  liveSweepCoordinatorStaleMail,
  loadMailStaleExpirePolicy,
  sweepAllCoordinatorsStaleMail,
  sweepCoordinatorStaleMail,
  type ChecklistProgressEvent,
} from './index.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setCreatedAt(store: MsgStore, id: number, iso: string): void {
  store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(iso, id);
}

describe('MAIL-STALE-EXPIRE live helpers', () => {
  test('checklistCellProgress detects closed cells, post-mail movement, pre-mail/add stagnation, and fail-open errors', () => {
    const mail = { createdAt: '2026-12-01T10:00:00.000Z' };

    expect(
      checklistCellProgress('C-GREEN', mail, () => [
        { at: '2026-12-01T08:00:00.000Z', by: 'JUDGE-BUTLER', field: 'status', to: 'green' },
      ]),
    ).toEqual({ cellId: 'C-GREEN', moved: true, statusLine: 'status green by JUDGE-BUTLER' });

    expect(
      checklistCellProgress('C-MOVED', mail, () => [
        { at: '2026-12-01T09:00:00.000Z', by: 'OP', field: 'add', to: {} },
        { at: '2026-12-01T12:00:00.000Z', by: 'HAND-1', field: 'writer', to: { seat: 'HAND-1' } },
      ]),
    ).toEqual({ cellId: 'C-MOVED', moved: true, statusLine: 'writer -> HAND-1 by HAND-1' });

    expect(
      checklistCellProgress('C-STALLED', mail, () => [
        { at: '2026-12-01T09:00:00.000Z', by: 'OP', field: 'claim', to: 'TC' },
        { at: '2026-12-01T11:00:00.000Z', by: 'OP', field: 'add', to: {} },
      ]),
    ).toBeNull();

    expect(
      checklistCellProgress('C-THROW', mail, () => {
        throw new Error('sqlite unavailable');
      }),
    ).toBeNull();
  });

  test('sweepAllCoordinatorsStaleMail sweeps multiple coordinators, excludes crown mail, deletes 0 rows, and is idempotent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stale-expire-live-'));
    dirs.push(dir);
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const t0 = Date.parse('2026-12-02T12:00:00.000Z');
      const staleAt = '2026-12-01T20:00:00.000Z';
      const freshAt = '2026-12-02T10:00:00.000Z';

      const tcMoved = store.post({
        from: 'HAND-1',
        to: 'TC',
        kind: 'hand-raise',
        intent: 'request',
        needsAck: true,
        body: '✋ cell C-1 moved',
        refs: ['cell:C-1', 'hand:raise'],
      }, { dedupe: false });
      setCreatedAt(store, tcMoved.id, staleAt);

      const uxStalled = store.post({
        from: 'HAND-2',
        to: 'UX',
        kind: 'steward-exception',
        intent: 'request',
        needsAck: true,
        body: '[행정관 예외] cell C-2 stalled',
        refs: ['cell:C-2', 'steward-exception'],
      }, { dedupe: false });
      setCreatedAt(store, uxStalled.id, staleAt);

      const tcCrown = store.post({
        from: 'OP',
        to: 'TC',
        kind: 'hand-raise',
        intent: 'request',
        needsAck: true,
        body: '\u{1F451} 원문 — never auto expire',
        refs: ['cell:C-3', 'hand:raise'],
      }, { dedupe: false });
      setCreatedAt(store, tcCrown.id, staleAt);

      const tcFresh = store.post({
        from: 'HAND-3',
        to: 'TC',
        kind: 'hand-raise',
        intent: 'request',
        needsAck: true,
        body: '✋ fresh raise',
        refs: ['cell:C-4', 'hand:raise'],
      }, { dedupe: false });
      setCreatedAt(store, tcFresh.id, freshAt);

      const history: Record<string, readonly ChecklistProgressEvent[]> = {
        'C-1': [{ at: '2026-12-02T01:00:00.000Z', by: 'HAND-1', field: 'status', to: 'green' }],
        'C-2': [{ at: '2026-12-01T18:00:00.000Z', by: 'UX', field: 'claim', to: 'UX' }],
      };
      const policy = loadMailStaleExpirePolicy();
      const first = sweepAllCoordinatorsStaleMail({
        store,
        now: new Date(t0),
        policy,
        lookupCell: (id, msg) => checklistCellProgress(id, msg, (cid) => history[cid] ?? []),
      });

      expect(first.repliedAndAcked).toBe(1);
      expect(first.stewardCards).toBe(1);
      expect(first.deleted).toBe(0);
      expect(first.excludedCrown).toBe(1);
      expect(first.remainingStaleUnacked).toBe(0);
      expect(store.explicitAck('TC', tcMoved.id)).toBe('done');
      expect(store.explicitAck('UX', uxStalled.id)).toBe('done');
      expect(store.explicitAck('TC', tcCrown.id)).toBeNull();
      expect(store.explicitAck('TC', tcFresh.id)).toBeNull();
      expect(store.getMessage(tcMoved.id)).not.toBeNull();
      expect(store.getMessage(uxStalled.id)).not.toBeNull();

      const second = sweepAllCoordinatorsStaleMail({
        store,
        now: new Date(t0 + 60_000),
        policy,
        lookupCell: (id, msg) => checklistCellProgress(id, msg, (cid) => history[cid] ?? []),
      });
      expect(second.repliedAndAcked).toBe(0);
      expect(second.stewardCards).toBe(0);
      expect(second.remainingStaleUnacked).toBe(0);
    } finally {
      store.close();
    }
  });

  test('liveSweepCoordinatorStaleMail completes cleanly on empty store', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stale-expire-empty-'));
    dirs.push(dir);
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const res = liveSweepCoordinatorStaleMail(store, new Date('2026-12-02T12:00:00.000Z'));
      expect(res.deleted).toBe(0);
      expect(res.remainingStaleUnacked).toBe(0);
      expect(res.line).toContain('stale-expire 12h+');
    } finally {
      store.close();
    }
  });

  test('failure path 1: read failure injection records unread failure without crashing and deletes 0 rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stale-expire-readfail-'));
    dirs.push(dir);
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const origList = store.list.bind(store);
      store.list = () => {
        throw new Error('sqlite read I/O error');
      };
      const policy = loadMailStaleExpirePolicy();
      const res = sweepCoordinatorStaleMail({
        store,
        seat: 'TC',
        now: new Date('2026-12-02T12:00:00.000Z'),
        policy,
        lookupCell: () => null,
      });
      expect(res.readFailed).toBe(true);
      expect(res.readError).toBe('sqlite read I/O error');
      expect(res.scanned).toBe(0);
      expect(res.deleted).toBe(0);
      expect(res.items).toEqual([
        { msgId: 0, from: 'TC', to: 'TC', cellId: null, outcome: 'read-failed', error: 'sqlite read I/O error' },
      ]);

      const body = createStaleExpireAgentBody({ store, seat: 'TC', policy, lookupCell: () => null });
      const obs = await body.observe({
        now: new Date('2026-12-02T12:00:00.000Z'),
        card: readGraphBody('silence-watch-agent').card,
        state: emptyAgentState(),
        recall: null,
        level: 'L1',
      });
      expect(obs.kpi).toBe(0);
      expect(obs.facts[0]).toContain('[read-failed]');
      store.list = origList;
    } finally {
      store.close();
    }
  });

  test('failure path 2: post/ack/card write failures record errors, preserve originals, and avoid duplicate posts on retry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stale-expire-writefail-'));
    dirs.push(dir);
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const staleAt = '2026-12-01T18:00:00.000Z';
      const moved = store.post({ from: 'HAND-1', to: 'TC', kind: 'hand-raise', intent: 'request', needsAck: true, body: '✋ C-M', refs: ['cell:C-M'] }, { dedupe: false });
      const stalled = store.post({ from: 'HAND-2', to: 'TC', kind: 'steward-exception', intent: 'request', needsAck: true, body: '[예외] C-S', refs: ['cell:C-S'] }, { dedupe: false });
      setCreatedAt(store, moved.id, staleAt);
      setCreatedAt(store, stalled.id, staleAt);

      const origPost = store.post.bind(store);
      const origAck = store.ackMessage.bind(store);
      store.post = ((input, opts) => {
        if (input.kind === 'steward-exception') throw new Error('disk-full-card');
        return origPost(input, opts);
      }) as typeof store.post;
      store.ackMessage = ((seat, id, mode) => {
        if (id === moved.id) throw new Error('ack-locked');
        return origAck(seat, id, mode);
      }) as typeof store.ackMessage;

      const policy = loadMailStaleExpirePolicy();
      const first = sweepCoordinatorStaleMail({
        store,
        seat: 'TC',
        now: new Date('2026-12-02T12:00:00.000Z'),
        policy,
        lookupCell: (id) => (id === 'C-M' ? { cellId: 'C-M', moved: true, statusLine: 'ready' } : null),
      });

      expect(first.writeFailures).toBe(2);
      expect(first.repliedAndAcked).toBe(0);
      expect(first.stewardCards).toBe(0);
      expect(first.deleted).toBe(0);
      expect(first.items.filter((i) => i.outcome === 'write-failed')).toHaveLength(2);
      expect(store.getMessage(moved.id)).not.toBeNull();
      expect(store.getMessage(stalled.id)).not.toBeNull();

      // Restore writes and retry: moved reply was already posted via provenance, so zero duplicates!
      store.post = origPost;
      store.ackMessage = origAck;
      const retry = sweepCoordinatorStaleMail({
        store,
        seat: 'TC',
        now: new Date('2026-12-02T12:01:00.000Z'),
        policy,
        lookupCell: (id) => (id === 'C-M' ? { cellId: 'C-M', moved: true, statusLine: 'ready' } : null),
      });

      expect(retry.writeFailures).toBe(0);
      expect(retry.repliedAndAcked).toBe(1);
      expect(retry.stewardCards).toBe(1);
      expect(retry.items.find((i) => i.msgId === moved.id)?.reusedExistingPost).toBe(true);
      expect(store.list('HAND-1', 0, 50, { includeAcked: true }).filter((m) => m.replyTo === moved.id)).toHaveLength(1);
      expect(store.list('OP', 0, 50, { includeAcked: true }).filter((m) => m.refs?.includes(`stale-mail:${stalled.id}`))).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test('failure path 3 & 4: concurrent sweep overlap & mid-sweep restart preserve originals with zero duplicates', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stale-expire-concur-restart-'));
    dirs.push(dir);
    const dbPath = join(dir, 'messages.db');
    let store = new MsgStore(dbPath);
    try {
      const staleAt = '2026-12-01T18:00:00.000Z';
      const m1 = store.post({ from: 'HAND-1', to: 'TC', kind: 'hand-raise', intent: 'request', needsAck: true, body: '✋ C-1', refs: ['cell:C-1'] }, { dedupe: false });
      const m2 = store.post({ from: 'HAND-2', to: 'TC', kind: 'steward-exception', intent: 'request', needsAck: true, body: '[예외] C-2', refs: ['cell:C-2'] }, { dedupe: false });
      setCreatedAt(store, m1.id, staleAt);
      setCreatedAt(store, m2.id, staleAt);

      const policy = loadMailStaleExpirePolicy();
      let concurrentReceipt: ReturnType<typeof sweepCoordinatorStaleMail> | null = null;
      let triggeredConcurrent = false;
      let crashOnSecond = true;

      // Simulate concurrent overlap on first message + simulated crash on second message
      expect(() => {
        sweepCoordinatorStaleMail({
          store,
          seat: 'TC',
          now: new Date('2026-12-02T12:00:00.000Z'),
          policy,
          lookupCell: (id) => (id === 'C-1' ? { cellId: 'C-1', moved: true, statusLine: 'merged' } : null),
          onBeforeMessageWrite(msg) {
            if (!triggeredConcurrent && msg.id === m1.id) {
              triggeredConcurrent = true;
              concurrentReceipt = sweepCoordinatorStaleMail({
                store,
                seat: 'TC',
                now: new Date('2026-12-02T12:00:00.000Z'),
                policy,
                lookupCell: (id) => (id === 'C-1' ? { cellId: 'C-1', moved: true, statusLine: 'merged' } : null),
              });
            } else if (crashOnSecond && msg.id === m2.id) {
              crashOnSecond = false;
              throw new Error('SIGINT simulated mid-sweep process crash');
            }
          },
        });
      }).not.toThrow();

      // Note: inner onBeforeMessageWrite error is caught per-message as write-failed on m2 while m1 completed concurrently or in outer!
      expect(concurrentReceipt).not.toBeNull();
      expect(concurrentReceipt!.skippedConcurrent).toBe(1);

      // Simulate restart by closing and re-opening MsgStore from disk, then rerun sweep cleanly
      store.close();
      store = new MsgStore(dbPath);
      const afterRestart = sweepCoordinatorStaleMail({
        store,
        seat: 'TC',
        now: new Date('2026-12-02T12:02:00.000Z'),
        policy,
        lookupCell: (id) => (id === 'C-1' ? { cellId: 'C-1', moved: true, statusLine: 'merged' } : null),
      });

      expect(afterRestart.deleted).toBe(0);
      expect(afterRestart.remainingStaleUnacked).toBe(0);
      expect(store.getMessage(m1.id)).not.toBeNull();
      expect(store.getMessage(m2.id)).not.toBeNull();
      expect(store.list('HAND-1', 0, 50, { includeAcked: true }).filter((m) => m.replyTo === m1.id)).toHaveLength(1);
      expect(store.list('OP', 0, 50, { includeAcked: true }).filter((m) => m.refs?.includes(`stale-mail:${m2.id}`))).toHaveLength(1);
    } finally {
      store.close();
    }
  });
});
