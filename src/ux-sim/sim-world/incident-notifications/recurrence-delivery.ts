import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { raise, resolve } from '../../../kit/incident/index.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RECURRENCE-DELIVERY',
  title: 'A new detection of a resolved incident is delivered inside the deduplication window',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'sim-incident-recurrence-'));
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      const deliveries: ReturnType<typeof postIncidentMail>[] = [];
      const io = liveIncidentIo(dir, (key, to, body, meta) => {
        deliveries.push(postIncidentMail(store, { from: 'LAND-GRAPH', key, to, body, meta }));
      });
      if (!io?.notify) return { ok: false, reason: 'incident policy unavailable', diff: 'missing incident policy' };

      const input = { key: 'pr-600-merge-conflict', owner: 'WORK-01', severity: 'P2', detail: 'conflict', by: 'detector' };
      const firstAt = new Date('2026-12-01T10:00:00.000Z');
      const resolvedAt = new Date('2026-12-01T10:30:00.000Z');
      const secondAt = new Date('2026-12-01T11:00:00.000Z');

      const first = raise(io, input, firstAt);
      const notice = first.notices[0];
      if (first.outcome !== 'opened' || !notice) {
        return { ok: false, reason: 'initial incident did not open', diff: JSON.stringify(first) };
      }
      io.notify(notice);

      const closed = resolve(io, input.key, { by: 'WORK-01', why: 'fixed' }, resolvedAt);
      const second = raise(io, input, secondAt);
      const mails = store.list('WORK-01', 0, 100, { includeAcked: true });

      const freshFlags = deliveries.map((d) => d.fresh);
      const withinWindow = secondAt.getTime() - firstAt.getTime() < 120 * 60_000;
      const ok = Boolean(closed)
        && second.outcome === 'opened'
        && first.incident?.detectedAt === firstAt.toISOString()
        && second.incident?.detectedAt === secondAt.toISOString()
        && withinWindow
        && freshFlags.length === 3
        && freshFlags[0] === true
        && freshFlags[1] === false
        && freshFlags[2] === true
        && deliveries[1]?.id === deliveries[0]?.id
        && deliveries[2]?.id !== deliveries[0]?.id
        && mails.length === 2;

      ctx.recorder.event('incident.recurrence-delivery', {
        synthetic: true,
        firstAt: first.incident?.detectedAt,
        secondAt: second.incident?.detectedAt,
        freshFlags,
        mailCount: mails.length,
      });

      return ok
        ? { ok: true }
        : { ok: false, reason: 'incident recurrence dedupe invariant failed', diff: JSON.stringify({ freshFlags, mailCount: mails.length }) };
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
