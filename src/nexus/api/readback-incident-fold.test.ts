import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../kit/incident/index.js';
import {
  foldedReadbackIncidentKey,
  raiseFoldedReadbackIncident,
  recordReadbackFailuresConcurrent,
  type ReadbackFailureEvent,
} from './readback-incident-fold.js';

function tempIo(root: string): IncidentIo {
  const loaded = loadIncidentPolicy();
  if (!loaded.policy) throw new Error(loaded.error ?? 'missing incident policy');
  return { stateRoot: root, policy: loaded.policy };
}

describe('readback incident fold', () => {
  test('9 readback failures on the same target (including concurrent watches) produce exactly 1 incident', async () => {
    const root = mkdtempSync(`${tmpdir()}/rb-fold-9-`);
    try {
      const io = tempIo(root);
      const t0 = new Date('2026-12-09T05:00:00Z');
      const failures: ReadbackFailureEvent[] = Array.from({ length: 9 }, (_, i) => ({
        action: 'mail-seen',
        target: i % 2 === 0 ? 'HAND-91' : 'hand-91',
        owner: 'SILENCE-WATCH',
        by: `WATCHER-${(i % 3) + 1}`,
        detail: `watch #${i + 1} did not confirm mail-seen`,
        ref: `mail:${900 + i}`,
      }));

      // First batch injected sequentially (3 failures), second batch concurrently (6 failures via Promise.all)
      for (const f of failures.slice(0, 3)) {
        raiseFoldedReadbackIncident(io, f, t0);
      }
      const concurrent = await recordReadbackFailuresConcurrent(io, failures.slice(3), t0);

      const incidents = readIncidents(io);
      expect(incidents).toHaveLength(1);
      expect(incidents[0]?.key).toBe('readback:mail-seen:HAND-91');
      expect(incidents[0]?.meta.count).toBe(9);
      expect(concurrent.openedCount).toBe(0);
      expect(concurrent.mergedCount).toBe(6);
      expect(concurrent.incidentsCreated).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('distinct targets remain independent incidents (E1 baseline preservation)', async () => {
    const root = mkdtempSync(`${tmpdir()}/rb-fold-distinct-`);
    try {
      const io = tempIo(root);
      const t0 = new Date('2026-12-09T05:10:00Z');
      const batch = await recordReadbackFailuresConcurrent(
        io,
        [
          { action: 'mail-seen', target: 'HAND-A', owner: 'DSP', by: 'W1', detail: 'A unconfirmed', ref: 'mail:1' },
          { action: 'mail-seen', target: 'HAND-B', owner: 'DSP', by: 'W1', detail: 'B unconfirmed', ref: 'mail:2' },
        ],
        t0,
      );
      expect(batch.openedCount).toBe(2);
      expect(batch.incidentsCreated).toBe(2);
      expect(readIncidents(io).map((x) => x.key).sort()).toEqual(['readback:mail-seen:HAND-A', 'readback:mail-seen:HAND-B']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('normalizes canonical fold keys across case and unmeasured flag', () => {
    expect(foldedReadbackIncidentKey({ action: 'wake', target: ' hand-77 ' })).toBe('readback:wake:HAND-77');
    expect(foldedReadbackIncidentKey({ action: 'wake', target: 'HAND-77', unmeasured: true })).toBe('unmeasured:wake:HAND-77');
  });
});
