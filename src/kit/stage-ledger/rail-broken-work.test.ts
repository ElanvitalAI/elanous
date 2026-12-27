import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore } from '../gate-desk/index.js';
import { recordHandLedgerEvents, recordHostReadinessHeartbeat, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { captureInstallWorkSnapshot, compareInstallWork, recordInstallWorkSnapshot } from './rail-broken-work.js';
import { readRailRows } from './rail.js';

function withTempRoot(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'rail-broken-work-'));
  try { fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

describe('rail-broken-work', () => {
  test('counts cut gate-desk jobs and hand turns between build switch and next heartbeat, leaving nonresponding host unknown', () => {
    withTempRoot(root => {
      const t0 = Date.UTC(2026, 11, 25, 6, 0, 0);
      const iso = (ms: number) => new Date(t0 + ms).toISOString();
      mkdirSync(join(root, 'gate-desk'), { recursive: true });
      writeFileSync(join(root, 'gate-desk', 'last-dispatch.json'), JSON.stringify({ at: iso(-10_000) }));

      const store = fileDeskStore(join(root, 'gate-desk'), () => t0);
      store.write({
        schema: 1, key: 'job-cut', kind: 'pregate', by: 'TM', params: {}, status: 'running',
        attempt: 1, submittedAt: iso(-20_000), queuedAt: iso(-15_000), startedAt: iso(-10_000), updatedAt: iso(-10_000), host: 'hq',
      });
      store.write({
        schema: 1, key: 'job-ok', kind: 'pregate', by: 'TM', params: {}, status: 'running',
        attempt: 1, submittedAt: iso(-20_000), queuedAt: iso(-15_000), startedAt: iso(-10_000), updatedAt: iso(-10_000), host: 'hq',
      });

      const rlPath = resourceLedgerPath(root);
      recordHandLedgerEvents([
        { event: 'hand-event', at: iso(-12_000), seq: 1, hand: 'HAND-A', sessionId: 's-a', turnId: 't-a', kind: 'session.updated', payload: { host: 'hq' } },
        { event: 'hand-event', at: iso(-10_000), seq: 2, hand: 'HAND-A', sessionId: 's-a', turnId: 't-a', kind: 'turn.started', payload: {} },
        { event: 'hand-event', at: iso(-12_000), seq: 1, hand: 'HAND-B', sessionId: 's-b', turnId: 't-b', kind: 'session.updated', payload: { host: 'hq' } },
        { event: 'hand-event', at: iso(-10_000), seq: 2, hand: 'HAND-B', sessionId: 's-b', turnId: 't-b', kind: 'turn.started', payload: {} },
      ], rlPath);

      const before = captureInstallWorkSnapshot(root, 'hq', new Date(t0));
      expect(before.deskDispatchAt).toBe(iso(-10_000));
      expect(before.runningJobs).toHaveLength(2);
      expect(before.runningHandTurns).toHaveLength(2);
      expect(recordInstallWorkSnapshot(root, { requestId: 'req-1', phase: 'before', kind: 'rail', actor: 'TEST', host: 'hq' }, before)).toBe(true);

      // Switch at +10s, heartbeat at +30s: job-cut lost at +15s, HAND-A interrupted at +20s, job-ok done at +18s, HAND-B completed at +22s.
      store.write({ ...store.read('job-cut')!, status: 'lost', endedAt: iso(15_000), updatedAt: iso(15_000) });
      store.write({ ...store.read('job-ok')!, status: 'done', endedAt: iso(18_000), updatedAt: iso(18_000), result: { rc: 0 } });
      recordHandLedgerEvents([
        { event: 'hand-event', at: iso(20_000), seq: 3, hand: 'HAND-A', sessionId: 's-a', turnId: 't-a', kind: 'turn.terminal', payload: { status: 'interrupted', disposition: 'broken' } },
        { event: 'hand-event', at: iso(22_000), seq: 3, hand: 'HAND-B', sessionId: 's-b', turnId: 't-b', kind: 'turn.terminal', payload: { status: 'completed', disposition: 'reusable' } },
      ], rlPath);
      recordHostReadinessHeartbeat({ host: 'hq', at: iso(30_000), sshAvailable: true, maintenance: false, gateProtected: false, tools: { bun: true, repoGit: true } }, rlPath);

      const after = captureInstallWorkSnapshot(root, 'hq', new Date(t0 + 35_000));
      expect(recordInstallWorkSnapshot(root, { requestId: 'req-1', phase: 'after', kind: 'rail', actor: 'TEST', host: 'hq' }, after)).toBe(true);

      const res = compareInstallWork(root, 'req-1', before, after, [
        { host: 'hq', answered: true, switchAt: iso(10_000) },
        { host: 'gone', answered: false, switchAt: null },
      ]);
      expect(res.cut).toBe(2);
      expect(res.unknown).toBe(1);
      expect(res.killedHands).toEqual(['HAND-A']);
      expect(res.killedJobs).toEqual(['job-cut']);
      expect(res.byHost).toEqual([
        {
          host: 'hq', status: 'measured', switchAt: iso(10_000), nextHeartbeatAt: iso(30_000),
          cut: 2, jobsCut: 1, handTurnsCut: 1, killedHands: ['HAND-A'], killedJobs: ['job-cut'],
        },
        {
          host: 'gone', status: 'unknown', switchAt: null, nextHeartbeatAt: null,
          cut: null, jobsCut: null, handTurnsCut: null, killedHands: [], killedJobs: [],
        },
      ]);
      expect(readRailRows(root).filter(r => r.phase === 'event')).toHaveLength(2);
    });
  });

  test('unreadable resource ledger fails closed as unknown (null), never zero', () => {
    withTempRoot(root => {
      const rlPath = resourceLedgerPath(root);
      mkdirSync(join(root, 'resource-ledger'), { recursive: true });
      writeFileSync(rlPath, '{"event":"hand-event",bad json\n');
      const before = captureInstallWorkSnapshot(root, 'hq', new Date('2026-12-25T06:00:00Z'));
      expect(before.handTurnsReadError).toBe(true);
      const after = captureInstallWorkSnapshot(root, 'hq', new Date('2026-12-25T06:01:00Z'));
      const res = compareInstallWork(root, 'req-err', before, after, [{ host: 'hq', answered: true, switchAt: '2026-12-25T06:00:10Z' }]);
      expect(res.cut).toBeNull();
      expect(res.unknown).toBe(1);
      expect(res.byHost[0]!.cut).toBeNull();
    });
  });
});
