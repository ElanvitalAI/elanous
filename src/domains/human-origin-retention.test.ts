import { describe, expect, test } from 'bun:test';
import {
  SURFACE_SIGNAL_RETENTION_DAYS,
  listHumanOriginArchive,
  loadHumanOriginRetentionPolicy,
  openSurfaceEventsDb,
  parseHumanOriginRetentionPolicy,
  pruneStaleEvents,
  recordEvent,
} from './surface-events.js';

const BASE_MS = Date.UTC(2026, 11, 1, 0, 0, 0);

function isoOffsetDays(days: number): string {
  return new Date(BASE_MS + days * 24 * 3600 * 1000).toISOString();
}

describe('MEM-HUMAN-ORIGIN-RETENTION-POLICY (src/domains/surface-events.ts)', () => {
  test('declarative policy contract loads cleanly and enforces non-recall long-term retention', () => {
    const policy = loadHumanOriginRetentionPolicy();
    expect(policy.rawSignalRetentionDays).toBe(SURFACE_SIGNAL_RETENTION_DAYS);
    expect(policy.humanOriginRetentionDays).toBeGreaterThan(policy.rawSignalRetentionDays);
    expect(policy.archiveTable).toBe('human_origin_archive');
    expect(policy.recallable).toBe(false);
    expect(policy.archiveBeforeSignalPrune).toBe(true);

    expect(() => parseHumanOriginRetentionPolicy(null)).toThrow();
    expect(() =>
      parseHumanOriginRetentionPolicy({
        version: 1,
        raw_signal_retention_days: policy.rawSignalRetentionDays,
        human_origin_retention_days: policy.humanOriginRetentionDays,
        archive_table: 'human_origin_archive',
        recallable: true,
        archive_before_signal_prune: true,
      }),
    ).toThrow();
    expect(() =>
      parseHumanOriginRetentionPolicy({
        version: 1,
        raw_signal_retention_days: policy.humanOriginRetentionDays,
        human_origin_retention_days: policy.rawSignalRetentionDays,
        archive_table: 'human_origin_archive',
        recallable: false,
        archive_before_signal_prune: true,
      }),
    ).toThrow();
  });

  test('archives expired human-origin signals into non-recall human_origin_archive while dropping non-human signals', () => {
    const policy = loadHumanOriginRetentionPolicy();
    const db = openSurfaceEventsDb(':memory:');
    try {
      const oldTs = isoOffsetDays(-(policy.rawSignalRetentionDays + 3));
      const humanId = recordEvent(db, {
        surface: 'ext:claude-code',
        direction: 'inbound',
        kind: 'utterance',
        text: 'keep my original directive in long-term archive',
        refs: JSON.stringify({ utteranceOrigin: 'human', sessionId: 'sess-h1' }),
        ts: oldTs,
      });
      recordEvent(db, {
        surface: 'ext:tui-observe',
        direction: 'inbound',
        kind: 'frame',
        text: 'ephemeral tui frame',
        ts: oldTs,
      });

      const beforeEvents = (db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
      const beforeFts = (db.prepare('SELECT COUNT(*) AS n FROM events_fts').get() as { n: number }).n;
      expect(beforeEvents).toBe(0);
      expect(beforeFts).toBe(0);

      pruneStaleEvents(db, { nowExpr: isoOffsetDays(0), retentionPolicy: policy });

      const remainingSignals = (db.prepare('SELECT COUNT(*) AS n FROM signals').get() as { n: number }).n;
      expect(remainingSignals).toBe(0);

      const archived = listHumanOriginArchive(db);
      expect(archived).toHaveLength(1);
      expect(archived[0]?.id).toBe(humanId);
      expect(archived[0]?.text).toBe('keep my original directive in long-term archive');

      // Non-recall invariant: neither events nor events_fts received the archived human utterance.
      const afterEvents = (db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
      const afterFts = (db.prepare('SELECT COUNT(*) AS n FROM events_fts').get() as { n: number }).n;
      expect(afterEvents).toBe(0);
      expect(afterFts).toBe(0);

      // Past humanOriginRetentionDays, the archive entry expires cleanly.
      pruneStaleEvents(db, {
        nowExpr: isoOffsetDays(policy.humanOriginRetentionDays + 10),
        retentionPolicy: policy,
      });
      expect(listHumanOriginArchive(db)).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});
