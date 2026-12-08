import { describe, expect, test } from 'bun:test';
import { computeRailLostWork, type RailWorkAtPark, type RailWorkResolution } from './kpi.js';

const local = { railId: 'install-17', host: 'local', service: 'job-desk' };
const remote = { ...local, host: 'remote' };
const otherService = { ...local, service: 'mission-worker' };
const parked: RailWorkAtPark = {
  ...local, workId: 'job-41', startedVersion: 'edition-a', epoch: 7, checkpointRef: 'checkpoints/job-41/7',
};
const resume: RailWorkResolution = { ...parked, kind: 'resume', receiptId: 'resume-41-7' };
const terminal: RailWorkResolution = { ...parked, kind: 'terminal', receiptId: 'terminal-41-7' };

describe('rail lost work projection', () => {
  test('deduplicates work and receipt replays independently', () => {
    const result = computeRailLostWork([local], [local], [parked, parked], [resume, resume, terminal]);
    expect(result).toEqual({
      lostWork: 0, observedLostWork: 0, expectedScopes: [local], unmeasuredScopes: [], coverage: 'complete',
      observedUniqueWork: 1, resolvedBy: { terminal: 1, requeue: 0 },
      resolutions: [terminal], unresolved: [], duplicateReceipts: 1,
    });
  });

  test('partially collected logs leave the total unknown, including with a duplicate', () => {
    for (const copies of [[terminal], [terminal, terminal]]) {
      const remoteWork = { ...parked, ...remote };
      const result = computeRailLostWork([local, remote], [local], [parked, remoteWork], copies);
      expect(result).toMatchObject({
        lostWork: null, observedLostWork: 0, observedUniqueWork: 2, coverage: 'partial',
        unmeasuredScopes: [remote], unresolved: [remoteWork], duplicateReceipts: copies.length - 1,
      });
    }
    expect(computeRailLostWork([], [], [], [])).toMatchObject({ lostWork: null, coverage: 'unmeasured' });
  });

  test('preserves the starting edition and checkpoint while fencing stale and unscoped receipts', () => {
    const latest = { ...parked, epoch: 8, checkpointRef: 'checkpoints/job-41/8' };
    const result = computeRailLostWork([local, otherService], [local], [parked, latest], [
      resume,
      { ...resume, ...latest, startedVersion: 'edition-b' },
      { ...resume, ...latest, checkpointRef: 'another-checkpoint' },
      { ...resume, ...latest, service: '' },
    ]);
    expect(result).toMatchObject({
      lostWork: null, observedLostWork: 0, observedUniqueWork: 1, unmeasuredScopes: [otherService],
      resolutions: [], unresolved: [latest],
    });
  });

  test('same ID dedupes only within the same rail, host and service', () => {
    const work = [parked, { ...parked, ...remote }, { ...parked, ...otherService }, { ...parked, railId: 'install-18' }];
    const result = computeRailLostWork(work, work, work, [
      { ...resume, kind: 'terminal' },
      { ...resume, ...remote, kind: 'requeue' },
      { ...terminal, ...otherService },
    ], [work[3]!, work[3]!]);
    expect(result).toMatchObject({
      lostWork: 1, observedLostWork: 1, observedUniqueWork: 4, duplicateReceipts: 0,
      resolvedBy: { terminal: 2, requeue: 1 }, unresolved: [],
    });
  });

  test('resume and a stale absence observation leave the same work unresolved', () => {
    expect(computeRailLostWork([local], [local], [parked], [resume], [{ ...parked, epoch: parked.epoch - 1 }])).toMatchObject({
      lostWork: null, observedLostWork: 0, coverage: 'complete', unresolved: [parked], resolutions: [],
    });
  });
});

describe('fed kpi entry → rail lost work (RAIL-LOST-WORK-KPI)', () => {
  // Only the external collection boundary (this host's rail.jsonl rows) is faked; fedKpi → formatFedKpi run as shipped.
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  const { fedKpi, formatFedKpi } = require('./kpi.js') as typeof import('./kpi.js');
  const event = (meta: Record<string, unknown>, i: number) => ({
    stage: 'rail', id: `rail-park-${i}`, phase: 'event' as const, at: '2026-12-08T00:00:00.000Z',
    actor: 'RELEASE-ROCKET', reason: 'rail park', path: 'rail', subject: 'install-17',
    meta: { contract: 'rail-park@1', ...meta },
  });
  const work = { railId: 'install-17', host: 'local', service: 'job-desk', startedVersion: 'edition-a', epoch: 7 };
  const factsPath = () => join(mkdtempSync(join(tmpdir(), 'fed-rail-')), 'facts.jsonl');

  test('a clean rail reads 0 lost · a deliberate loss reads positive · the CLI line carries both', () => {
    const clean = [
      event({ ...work, record: 'park', workId: 'job-41', checkpointRef: 'cp/41' }, 1),
      event({ ...work, record: 'park', workId: 'job-42', checkpointRef: 'cp/42' }, 2),
      event({ ...work, record: 'receipt', kind: 'terminal', receiptId: 'r-41', workId: 'job-41', checkpointRef: 'cp/41' }, 3),
      event({ ...work, record: 'receipt', kind: 'requeue', receiptId: 'r-42', workId: 'job-42', checkpointRef: 'cp/42' }, 4),
      event({ ...work, record: 'receipt', kind: 'requeue', receiptId: 'r-42', workId: 'job-42', checkpointRef: 'cp/42' }, 5),
    ];
    const k0 = fedKpi({ window: '1h', path: factsPath(), railLedger: { host: 'local', rows: () => clean, expectedHosts: () => ['local'] } });
    expect(k0.railLostWork).toMatchObject({ lostWork: 0, coverage: 'complete', observedUniqueWork: 2, resolvedBy: { terminal: 1, requeue: 1 }, duplicateReceipts: 1 });
    expect(formatFedKpi(k0)).toContain('rail lost work: 0 · observed lost 0 · observed work 2 · unresolved 0 · terminal 1 · requeue 1 · coverage complete (0/1 scopes unmeasured)');

    const lost = [...clean, event({ ...work, record: 'park', workId: 'job-43', checkpointRef: 'cp/43' }, 6),
      event({ ...work, record: 'absent', workId: 'job-43', checkpointRef: 'cp/43' }, 7)];
    const k1 = fedKpi({ window: '1h', path: factsPath(), railLedger: { host: 'local', rows: () => lost, expectedHosts: () => ['local'] } });
    expect(k1.railLostWork).toMatchObject({ lostWork: 1, observedLostWork: 1, observedUniqueWork: 3 });
    expect(formatFedKpi(k1)).toContain('rail lost work: 1 · observed lost 1');
  });

  test('a world rail host whose rows are entirely missing leaves the total UNMEASURED (remote-scope-entirely-missing)', () => {
    // The remote log and every row of its scope are absent; only the local scope is in the collected rows.
    const rows = [
      event({ ...work, record: 'park', workId: 'job-41', checkpointRef: 'cp/41' }, 1),
      event({ ...work, record: 'receipt', kind: 'terminal', receiptId: 'r-41', workId: 'job-41', checkpointRef: 'cp/41' }, 2),
    ];
    const ledger = (hosts: readonly string[] | null) => ({ host: 'local', rows: () => rows, expectedHosts: () => hosts });
    const k = fedKpi({ window: '1h', path: factsPath(), railLedger: ledger(['local', 'remote']) });
    expect(k.railLostWork).toMatchObject({ lostWork: null, coverage: 'partial' });
    expect(k.railLostWork?.unmeasuredScopes.map(s => s.host)).toEqual(['remote']);
    expect(formatFedKpi(k)).toContain('rail lost work: UNMEASURED');
    // An unreadable expected-host source fails closed too.
    const ku = fedKpi({ window: '1h', path: factsPath(), railLedger: ledger(null) });
    expect(ku.railLostWork).toMatchObject({ lostWork: null });
    // The world names only this host → the local scope alone is complete.
    const kl = fedKpi({ window: '1h', path: factsPath(), railLedger: ledger(['local']) });
    expect(kl.railLostWork).toMatchObject({ lostWork: 0, coverage: 'complete' });
    // Only a remote host's rows were collected → this host's wildcard scope stays unmeasured too.
    const remoteOnly = [event({ ...work, host: 'remote', record: 'park', workId: 'job-51', checkpointRef: 'cp/51' }, 1)];
    const kr = fedKpi({ window: '1h', path: factsPath(), railLedger: { host: 'local', rows: () => remoteOnly, expectedHosts: () => ['local', 'remote'] } });
    expect(kr.railLostWork).toMatchObject({ lostWork: null, coverage: 'unmeasured' });
    expect(kr.railLostWork?.unmeasuredScopes.map(s => s.host).sort()).toEqual(['local', 'remote']);
  });

  test('an unscoped rail-park row poisons the total · no rows with an uncollected expected host reads UNMEASURED, not «no line»', () => {
    const rows = [
      event({ ...work, record: 'park', workId: 'job-41', checkpointRef: 'cp/41' }, 1),
      event({ ...work, record: 'receipt', kind: 'terminal', receiptId: 'r-41', workId: 'job-41', checkpointRef: 'cp/41' }, 2),
      event({ ...work, service: undefined, record: 'park', workId: 'job-42', checkpointRef: 'cp/42' }, 3),
    ];
    const ku = fedKpi({ window: '1h', path: factsPath(), railLedger: { host: 'local', rows: () => rows, expectedHosts: () => ['local'] } });
    expect(ku.railLostWork).toMatchObject({ lostWork: null });
    expect(formatFedKpi(ku)).toContain('rail lost work: UNMEASURED');
    for (const hosts of [['local', 'remote'], null]) {
      const k = fedKpi({ window: '1h', path: factsPath(), railLedger: { host: 'local', rows: () => [], expectedHosts: () => hosts } });
      expect(k.railLostWork).toMatchObject({ lostWork: null });
      expect(formatFedKpi(k)).toContain('rail lost work: UNMEASURED');
    }
  });

  test('a remote scope this host did not collect leaves the total UNMEASURED · no rail-park rows = UNMEASURED', () => {
    const rows = [event({ ...work, record: 'park', workId: 'job-41', checkpointRef: 'cp/41' }, 1),
      event({ ...work, host: 'remote', record: 'scope' }, 2)];
    const k = fedKpi({ window: '1h', path: factsPath(), railLedger: { host: 'local', rows: () => rows, expectedHosts: () => ['local'] } });
    expect(k.railLostWork).toMatchObject({ lostWork: null, coverage: 'partial' });
    expect(formatFedKpi(k)).toContain('rail lost work: UNMEASURED');
    // A parked row missing its work ID leaves that local scope unmeasured — never a confident 0.
    const broken = [event({ ...work, record: 'park', checkpointRef: 'cp/44' }, 1)];
    const kb = fedKpi({ window: '1h', path: factsPath(), railLedger: { host: 'local', rows: () => broken, expectedHosts: () => ['local'] } });
    expect(kb.railLostWork).toMatchObject({ lostWork: null, coverage: 'unmeasured' });
    expect(formatFedKpi(kb)).toContain('rail lost work: UNMEASURED');
    // No rail-park row even for a local-only world: «not collected» and «nothing parked» look alike → UNMEASURED, not a dropped line.
    const none = fedKpi({ window: '1h', path: factsPath(), railLedger: { host: 'local', rows: () => [], expectedHosts: () => ['local'] } });
    expect(none.railLostWork).toMatchObject({ lostWork: null, coverage: 'unmeasured' });
    expect(formatFedKpi(none)).toContain('rail lost work: UNMEASURED');
  });
});
