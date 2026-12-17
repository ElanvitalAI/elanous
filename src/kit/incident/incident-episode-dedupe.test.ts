import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { raise, resolve } from './index.js';
import { liveIncidentIo, postIncidentMail } from './live.js';

test('production incident notification dedupe delivers recurring detections with distinct detectedAt within 120 minutes while deduplicating retries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'incident-episode-dedupe-'));
  const store = new MsgStore(join(dir, 'messages.db'));
  try {
    const deliveries: ReturnType<typeof postIncidentMail>[] = [];
    const io = liveIncidentIo(dir, (key, to, body, meta) => {
      deliveries.push(postIncidentMail(store, { from: 'LAND-GRAPH', key, to, body, meta }));
    });
    expect(io).not.toBeNull();
    if (!io) throw new Error('incident policy unavailable');

    const input = { key: 'pr-600-merge-conflict', owner: 'WORK-01', severity: 'P2', detail: 'conflict', by: 'detector' };
    const firstAt = new Date('2026-12-01T10:00:00.000Z');
    const resolvedAt = new Date('2026-12-01T10:30:00.000Z');
    const secondAt = new Date('2026-12-01T11:00:00.000Z');

    const first = raise(io, input, firstAt);
    expect(first.outcome).toBe('opened');
    const notice = first.notices[0];
    expect(notice).toBeDefined();
    if (!notice) throw new Error('missing initial notice');

    // Retry of the exact same detection (`detectedAt` and `dedupeKey` identical) must stay deduplicated.
    if (!io.notify) throw new Error('missing incident notification port');
    io.notify(notice);

    const repeated = raise(io, input, new Date('2026-12-01T10:15:00.000Z'));
    expect(repeated.outcome).toBe('merged');
    expect(repeated.incident?.meta.count).toBe(2);
    expect(repeated.notices).toEqual([]);
    expect(repeated.incident?.detectedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(store.list('WORK-01', 0, 100, { includeAcked: true })).toHaveLength(1);

    // Resolve and re-detect within the 120-minute window -> distinct `detectedAt` must deliver a fresh mail.
    expect(resolve(io, input.key, { by: 'WORK-01', why: 'fixed' }, resolvedAt)).not.toBeNull();
    const second = raise(io, input, secondAt);
    expect(second.outcome).toBe('opened');

    expect(second.incident?.meta.count).toBe(1);
    const reopenedNotice = second.notices[0];
    if (!reopenedNotice) throw new Error('missing reopened incident notice');
    io.notify(reopenedNotice);
    expect(first.incident?.detectedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(second.incident?.detectedAt).toBe('2026-12-01T11:00:00.000Z');
    expect(second.incident?.key).toBe('pr-600-merge-conflict');
    const elapsedMin = (secondAt.getTime() - firstAt.getTime()) / 60_000;
    expect(elapsedMin).toBe(60); // 60m is strictly inside the 120m incident deduplication window.
    expect(deliveries.map((entry) => entry.fresh)).toEqual([true, false, true, false]);
    expect(deliveries[1]?.id).toBe(deliveries[0]?.id);
    expect(deliveries[2]?.id).not.toBe(deliveries[0]?.id);
    expect(deliveries[3]?.id).toBe(deliveries[2]?.id);

    const mails = store.list('WORK-01', 0, 100, { includeAcked: true });
    expect(mails).toHaveLength(2);
    expect(mails.map((mail) => mail.id).sort()).toEqual([deliveries[0]!.id, deliveries[2]!.id].sort());
    expect(mails.flatMap((mail) => mail.refs ?? []).filter((ref) => ref.endsWith(':0')).sort()).toEqual([
      'incident:pr-600-merge-conflict:2026-12-01T10:00:00.000Z:0',
      'incident:pr-600-merge-conflict:2026-12-01T11:00:00.000Z:0',
    ]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
