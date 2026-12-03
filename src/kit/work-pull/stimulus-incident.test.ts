import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, setItems } from '../../release-loop/checklist.js';
import { crossVersionStatusMap, writeSchedule } from '../../release-loop/feature-store.js';
import * as featureStore from '../../release-loop/feature-store.js';
import { liveWorkNextDeps } from '../../steward/space/work-next-cli.js';
import { poolCandidates, readyCells, workNext, type BoardCell } from '../../steward/space/work-next.js';
import { runFedSnapshotCli } from '../../fed-observe/fed-observe-cli.js';
import type { FedSources } from '../../fed-observe/snapshot.js';
import { loadIncidentPolicy, raise, readIncidents, type IncidentIo } from '../incident/index.js';
import { liveDetectSupplyHoles, liveSyncSupplyHoles, liveWorkNextContext } from './board-walk-live.js';
import { loadPullPolicy } from './index.js';
import { predecessorsSatisfied } from './predecessors.js';
import { detectSupplyHoles, type SyncSupplyHolesResult } from './stimulus-incident.js';

const isolatedRoots: string[] = [];
afterEach(() => {
  resetElanousConfigDir();
  for (const dir of isolatedRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = Date.parse('2026-12-01T12:00:00Z');
const ONE_MINUTE = 60_000; // not-policy: standard ms/min unit conversion for test timestamps

const mkCell = (id: string, status: string, predecessors: string[] = [], extra: Partial<BoardCell> = {}): BoardCell => ({
  id,
  title: id,
  status,
  owner: 'TC',
  priority: 'P0',
  doneCriterion: 'verified',
  predecessors,
  updatedAt: new Date(NOW - 75 * ONE_MINUTE).toISOString(),
  ...extra,
});

describe('WORK-PULL-CROSS-VERSION-PREDECESSOR — predecessorsSatisfied', () => {
  test('allows green/done on current or cross-version board; blocks yellow/red/missing fail-closed', () => {
    const local = new Map<string, string>([
      ['LOCAL-GREEN', 'green'],
      ['LOCAL-DONE', 'done'],
      ['LOCAL-OPEN', 'yellow'],
    ]);
    const cross = new Map<string, string>([
      ['PRIOR-0338', 'done'],
      ['PRIOR-0401', 'green'],
      ['PRIOR-OPEN', 'yellow'],
      ['PRIOR-RED', 'red'],
      ['LOCAL-OPEN', 'green'],
    ]);

    expect(predecessorsSatisfied({ predecessors: ['LOCAL-GREEN', 'LOCAL-DONE'] }, local, cross)).toBe(true);
    expect(predecessorsSatisfied({ predecessors: ['PRIOR-0338', 'PRIOR-0401'] }, local, cross)).toBe(true);
    expect(predecessorsSatisfied({ predecessors: ['PRIOR-0401', 'LOCAL-GREEN'] }, local, cross)).toBe(true);
    // Cross-version unfinished or unknown predecessors stay blocked (fail-closed)
    expect(predecessorsSatisfied({ predecessors: ['PRIOR-OPEN'] }, local, cross)).toBe(false);
    expect(predecessorsSatisfied({ predecessors: ['PRIOR-RED'] }, local, cross)).toBe(false);
    expect(predecessorsSatisfied({ predecessors: ['NEVER-EXISTED'] }, local, cross)).toBe(false);
    // Current board overrides cross-version status when the same cell is open on the current board
    expect(predecessorsSatisfied({ predecessors: ['LOCAL-OPEN'] }, local, cross)).toBe(false);
  });
});

describe('WORK-PULL-CROSS-VERSION-PREDECESSOR — detectSupplyHoles & selectors', () => {
  test('detectSupplyHoles unblocks 0.4.2 cells with green/done predecessors on 0.3.38-0.4.1 while blocking open/missing', () => {
    const stim = loadPullPolicy().stimulus!;
    const externalStatusById = new Map<string, string>([
      ['PRE-0338-DONE', 'done'],
      ['PRE-0401-GREEN', 'green'],
      ['PRE-0401-OPEN', 'yellow'],
    ]);
    const board: BoardCell[] = [
      mkCell('SCALE-S-APPROVAL', 'yellow', ['PRE-0338-DONE', 'PRE-0401-GREEN']),
      mkCell('STILL-BLOCKED-EXT', 'yellow', ['PRE-0401-OPEN']),
      mkCell('STILL-BLOCKED-MISSING', 'yellow', ['UNKNOWN-PRE']),
      mkCell('LOCAL-OPEN-DEP', 'yellow', [], { priority: 'P2', updatedAt: new Date(NOW - 5 * ONE_MINUTE).toISOString() }),
      mkCell('STILL-BLOCKED-LOCAL', 'yellow', ['LOCAL-OPEN-DEP']),
    ];

    const holes = detectSupplyHoles(board, {
      nowMs: NOW,
      policy: stim,
      isCoordinator: (s) => s === 'TC' || s === 'OP',
      externalStatusById,
    });
    expect(holes.map((h) => h.cellId)).toEqual(['SCALE-S-APPROVAL']);

    // Without externalStatusById, cross-version absent predecessors stay blocked (fail-closed)
    const holesWithoutCross = detectSupplyHoles(board, {
      nowMs: NOW,
      policy: stim,
      isCoordinator: (s) => s === 'TC' || s === 'OP',
    });
    expect(holesWithoutCross).toEqual([]);
  });

  test('readyCells, poolCandidates, and workNext resolve cross-version green/done predecessors', () => {
    const externalStatusById = new Map<string, string>([
      ['PRE-0401-GREEN', 'green'],
      ['PRE-0401-OPEN', 'yellow'],
    ]);
    const cells: BoardCell[] = [
      mkCell('SCALE-S-APPROVAL', 'yellow', ['PRE-0401-GREEN']),
      mkCell('BLOCKED-EXT-OPEN', 'yellow', ['PRE-0401-OPEN']),
      mkCell('BLOCKED-MISSING', 'yellow', ['NO-SUCH-CELL']),
    ];
    const common = {
      seat: 'HAND-01',
      scope: 'TC',
      nowMs: NOW,
      scopeOf: () => 'TC',
      lastActiveMs: () => undefined,
      externalStatusById,
    };

    expect(readyCells(cells, common).map((c) => c.id)).toEqual(['SCALE-S-APPROVAL']);
    expect(
      poolCandidates(cells, {
        ...common,
        isCoordinator: (s) => s === 'TC' || s === 'OP',
        isJudge: () => false,
        priorityOrder: [],
        skills: [],
      }).map((c) => c.cell.id),
    ).toEqual(['SCALE-S-APPROVAL']);

    const claimed = workNext('HAND-01', {
      now: () => NOW,
      version: '0.4.2',
      cells: () => cells,
      crossVersionStatus: () => externalStatusById,
      scopeOf: () => 'TC',
      isCoordinator: (s) => s === 'TC' || s === 'OP',
      lastActiveMs: () => undefined,
      swap: () => ({ outcome: 'swapped' }),
    });
    expect(claimed.code).toBe(0);
    if (claimed.code === 0) expect(claimed.cell.id).toBe('SCALE-S-APPROVAL');
  });

  test('crossVersionStatusMap reads SQLite assignments across 0.3.38-0.4.2 and feeds detectSupplyHoles', () => {
    const root = mkdtempSync(join(tmpdir(), 'cross-ver-predecessor-'));
    try {
      mkdirSync(join(root, 'release'), { recursive: true });
      const db = new Database(join(root, 'release', 'features.sqlite'));
      db.run('CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL)');
      db.run("INSERT INTO assignments (feature_id, version, status) VALUES ('PRE-0338', '0.3.38', 'done')");
      db.run("INSERT INTO assignments (feature_id, version, status) VALUES ('PRE-0401', '0.4.1', 'green')");
      db.run("INSERT INTO assignments (feature_id, version, status) VALUES ('PRE-0401', '0.4.0', 'yellow')");
      db.run("INSERT INTO assignments (feature_id, version, status) VALUES ('PRE-OPEN', '0.4.1', 'yellow')");
      db.close();

      const statusMap = crossVersionStatusMap(root);
      expect(statusMap.get('PRE-0338')).toBe('done');
      expect(statusMap.get('PRE-0401')).toBe('green');
      expect(statusMap.get('PRE-OPEN')).toBe('yellow');

      const stim = loadPullPolicy().stimulus!;
      const board: BoardCell[] = [
        mkCell('SCALE-S-APPROVAL', 'yellow', ['PRE-0338', 'PRE-0401']),
        mkCell('BLOCKED-BY-OPEN', 'yellow', ['PRE-OPEN']),
      ];
      const holes = detectSupplyHoles(board, {
        nowMs: NOW,
        policy: stim,
        isCoordinator: (s) => s === 'TC' || s === 'OP',
        externalStatusById: statusMap,
      });
      expect(holes.map((h) => h.cellId)).toEqual(['SCALE-S-APPROVAL']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('liveDetectSupplyHoles, liveSyncSupplyHoles, runFedSnapshotCli, and liveWorkNextDeps resolve cross-version predecessors from live SQLite ledger', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cross-ver-live-'));
    isolatedRoots.push(root);
    setElanousConfigDir(root);

    addItem('0.4.1', { id: 'PRE-CROSS-DONE', title: 'Prior done predecessor', priority: 'P0' });
    setItems('0.4.1', ['PRE-CROSS-DONE'], { status: 'done' }, 'OP');
    addItem('0.4.1', { id: 'PRE-CROSS-OPEN', title: 'Prior open predecessor', priority: 'P1' });

    addItem('0.4.2', { id: 'LIVE-UNBLOCKED', title: 'Unblocked by 0.4.1 done', priority: 'P0', owner: 'TC', predecessors: ['PRE-CROSS-DONE'] });
    addItem('0.4.2', { id: 'LIVE-BLOCKED', title: 'Blocked by 0.4.1 open', priority: 'P0', owner: 'TC', predecessors: ['PRE-CROSS-OPEN'] });

    const futureNow = Date.now() + 75 * ONE_MINUTE;
    const baseCtx = liveWorkNextContext(futureNow);
    const ctx = {
      ...baseCtx,
      working: () => ({ version: '0.4.2', board: '0.4.2', reason: 'board' as const, passed: [], line: '0.4.2 (test)' }),
    };

    const holes = liveDetectSupplyHoles('0.4.2', { now: futureNow, ctx });
    expect(holes.map((h) => h.cellId)).toEqual(['LIVE-UNBLOCKED']);

    const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
    let swept: SyncSupplyHolesResult | null = null;
    const sources: FedSources = {
      now: new Date(futureNow),
      installedSha: 'test0001',
      panes: [],
      pool: [],
      turns: [],
      errors: [],
      queues: [],
      mail: [],
      hands: [],
      blocks: [],
      landingFreeze: null,
      landHolds: [],
      commitments: { seat: 'OP', open: 0, overdue: 0, action: 0 },
      land: { lastAt: new Date(futureNow).toISOString(), landedToday: 0, pending: 0, mode: 'live' },
      judge: { queue: 0, medianWaitMin: 0 },
      loops: { windowMin: 60, ok: 0, goalNotMet: 0, failed: 0, stale: 0, running: 0, failing: [] },
      release: { version: '0.4.2', green: 0, yellow: 2, total: 2 },
      kpi: { landedPerHour: 0, opInboundPerHour: 0, idleWithWork: [] },
      unmeasured: [],
    };
    const rc = await runFedSnapshotCli({ quiet: true, save: true }, {
      now: () => new Date(futureNow),
      collect: async () => ({ sources }),
      syncWaitingCases: () => {},
      syncBlockClock: () => null,
      syncSupplyHoles: (nowDate) => {
        swept = liveSyncSupplyHoles(nowDate, { root, io, ctx });
        return swept;
      },
      save: () => true,
      out: () => {},
      err: () => {},
    });
    expect(rc).toBe(0);
    const sweptResult = swept as SyncSupplyHolesResult | null;
    expect(sweptResult?.holes.map((h) => h.cellId)).toEqual(['LIVE-UNBLOCKED']);
    expect(sweptResult?.opened.map((i) => i.incident?.key)).toEqual(['supply-hole:LIVE-UNBLOCKED']);

    const deps = liveWorkNextDeps('HAND-01', { version: '0.4.2', now: futureNow, ctx });
    const crossMap = deps.crossVersionStatus?.();
    expect(crossMap?.get('PRE-CROSS-DONE')).toBe('done');
    expect(crossMap?.get('PRE-CROSS-OPEN')).toBe('yellow');

    const ready = readyCells(deps.cells(), {
      seat: 'HAND-01',
      scope: 'TC',
      nowMs: futureNow,
      scopeOf: () => 'TC',
      lastActiveMs: () => undefined,
      externalStatusById: crossMap,
    });
    expect(ready.map((c) => c.id)).toEqual(['LIVE-UNBLOCKED']);
  });

  test('liveWorkNextContext logs diagnostic and fails closed when cross-version status store is unreadable', () => {
    const root = mkdtempSync(join(tmpdir(), 'cross-ver-unreadable-'));
    isolatedRoots.push(root);
    setElanousConfigDir(root);
    mkdirSync(join(root, 'release'), { recursive: true });
    writeFileSync(join(root, 'release', 'features.sqlite'), 'not-a-valid-sqlite-database', 'utf8');

    const logSpy = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const ctx = liveWorkNextContext(NOW);
      const map = ctx.crossVersionStatus?.();
      expect(map?.size).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(
        'pool',
        'cross-version-status-unreadable',
        expect.objectContaining({ error: expect.any(String) }),
      );
      expect(predecessorsSatisfied({ predecessors: ['ANY-PRE'] }, new Map(), map)).toBe(false);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('liveSyncSupplyHoles does not resolve existing supply-hole incidents when any walked board fails to read', () => {
    const root = mkdtempSync(join(tmpdir(), 'cross-ver-partial-'));
    isolatedRoots.push(root);
    setElanousConfigDir(root);

    addItem('0.4.2', { id: 'READABLE-HOLE', title: 'Readable board hole', priority: 'P0', owner: 'TC' });
    writeSchedule('0.4.3', { cutAt: '2026-12-03T00:00:00Z' }, 'OP', root);

    const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
    const preTime = new Date(Date.now());
    raise(io, { key: 'supply-hole:UNREADABLE-BOARD-HOLE', owner: 'TC', severity: 'P1', clockMin: 30, by: 'WORK-STIMULUS-PULL', detail: 'prior incident on unreadable board' }, preTime);

    const futureNow = preTime.getTime() + 75 * ONE_MINUTE;
    const baseCtx = liveWorkNextContext(futureNow);
    const ctx = {
      ...baseCtx,
      working: () => ({ version: '0.4.2', board: '0.4.2', reason: 'board' as const, passed: [], line: '0.4.2 (test)' }),
      cells: (v: string) => {
        if (v === '0.4.3') throw new Error('disk read failure on 0.4.3');
        return baseCtx.cells(v);
      },
    };

    const res = liveSyncSupplyHoles(new Date(futureNow), { root, io, ctx });
    expect(res?.opened.map((i) => i.incident?.key)).toEqual(['supply-hole:READABLE-HOLE']);
    expect(res?.resolved).toEqual([]);
    const activeKeys = readIncidents(io).filter((i) => i.state !== 'resolved').map((i) => i.key);
    expect(activeKeys).toContain('supply-hole:UNREADABLE-BOARD-HOLE');
    expect(activeKeys).toContain('supply-hole:READABLE-HOLE');
  });

  test('liveSyncSupplyHoles does not resolve existing supply-hole incidents when cross-version status SQLite fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'cross-ver-corrupt-sql-'));
    isolatedRoots.push(root);
    setElanousConfigDir(root);
    mkdirSync(join(root, 'release'), { recursive: true });

    const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
    const preTime = new Date(Date.now());
    raise(io, { key: 'supply-hole:CORRUPT-CROSS-HOLE', owner: 'TC', severity: 'P1', clockMin: 30, by: 'WORK-STIMULUS-PULL', detail: 'incident relying on 0.4.1 done predecessor' }, preTime);

    writeFileSync(join(root, 'release', 'features.sqlite'), 'not-a-valid-sqlite-database', 'utf8');
    const futureNow = preTime.getTime() + 75 * ONE_MINUTE;
    const logSpy = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const baseCtx = liveWorkNextContext(futureNow);
      const cell: BoardCell = mkCell('CORRUPT-CROSS-HOLE', 'yellow', ['PRE-0401'], {
        updatedAt: new Date(preTime.getTime()).toISOString(),
      });
      const ctx = {
        ...baseCtx,
        working: () => ({ version: '0.4.2', board: '0.4.2', reason: 'board' as const, passed: [], line: '0.4.2 (test)' }),
        cells: () => [cell],
      };

      const res = liveSyncSupplyHoles(new Date(futureNow), { root, io, ctx });
      expect(ctx.crossVersionStatusFailed?.()).toBe(true);
      expect(res?.holes).toEqual([]);
      expect(res?.resolved).toEqual([]);
      expect(readIncidents(io).filter((i) => i.state !== 'resolved').map((i) => i.key)).toEqual(['supply-hole:CORRUPT-CROSS-HOLE']);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('liveSyncSupplyHoles does not resolve existing supply-hole incidents when reading scheduled versions fails (even if crossVersionStatus succeeds)', () => {
    const root = mkdtempSync(join(tmpdir(), 'sched-read-fail-'));
    isolatedRoots.push(root);
    setElanousConfigDir(root);
    mkdirSync(join(root, 'release'), { recursive: true });

    const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
    const preTime = new Date(Date.now());
    raise(io, { key: 'supply-hole:SCHEDULED-BOARD-HOLE', owner: 'TC', severity: 'P1', clockMin: 30, by: 'WORK-STIMULUS-PULL', detail: 'prior incident on scheduled board when schedule lookup fails' }, preTime);

    // Corrupt features.sqlite so readSchedules throws inside readScheduledVersionsWithStatus(), while crossVersionStatus reports clean success.
    writeFileSync(join(root, 'release', 'features.sqlite'), 'not-a-valid-sqlite-database', 'utf8');
    const futureNow = preTime.getTime() + 75 * ONE_MINUTE;
    const logSpy = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const baseCtx = liveWorkNextContext(futureNow);
      const ctx = {
        ...baseCtx,
        working: () => ({ version: '0.4.2', board: '0.4.2', reason: 'board' as const, passed: [], line: '0.4.2 (test)' }),
        cells: () => [],
        crossVersionStatus: () => new Map(),
        crossVersionStatusFailed: () => false,
      };

      const res = liveSyncSupplyHoles(new Date(futureNow), { root, io, ctx });
      expect(ctx.crossVersionStatusFailed()).toBe(false);
      expect(logSpy).toHaveBeenCalledWith(
        'pool',
        'scheduled-versions-unreadable',
        expect.objectContaining({ error: expect.any(String) }),
      );
      expect(res?.resolved).toEqual([]);
      expect(readIncidents(io).filter((i) => i.state !== 'resolved').map((i) => i.key)).toEqual(['supply-hole:SCHEDULED-BOARD-HOLE']);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('liveSyncSupplyHoles does not resolve existing supply-hole incidents when features.sqlite is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'missing-ledger-'));
    isolatedRoots.push(root);
    setElanousConfigDir(root);
    mkdirSync(join(root, 'release'), { recursive: true });

    const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
    const preTime = new Date(Date.now());
    raise(io, { key: 'supply-hole:MISSING-LEDGER-HOLE', owner: 'TC', severity: 'P1', clockMin: 30, by: 'WORK-STIMULUS-PULL', detail: 'prior incident when ledger is absent or unmounted' }, preTime);

    const futureNow = preTime.getTime() + 75 * ONE_MINUTE;
    const logSpy = spyOn(debug, 'log').mockImplementation(() => {});
    try {
      const baseCtx = liveWorkNextContext(futureNow);
      const cell: BoardCell = mkCell('MISSING-LEDGER-HOLE', 'yellow', ['PRE-0401'], {
        updatedAt: new Date(preTime.getTime()).toISOString(),
      });
      const ctx = {
        ...baseCtx,
        working: () => ({ version: '0.4.2', board: '0.4.2', reason: 'board' as const, passed: [], line: '0.4.2 (test)' }),
        cells: () => [cell],
      };

      const res = liveSyncSupplyHoles(new Date(futureNow), { root, io, ctx });
      expect(ctx.crossVersionStatusFailed?.()).toBe(true);
      expect(logSpy).toHaveBeenCalledWith(
        'pool',
        'scheduled-versions-unreadable',
        expect.objectContaining({ error: 'features.sqlite missing' }),
      );
      expect(logSpy).toHaveBeenCalledWith(
        'pool',
        'cross-version-status-unreadable',
        expect.objectContaining({ error: expect.any(String) }),
      );
      expect(res?.holes).toEqual([]);
      expect(res?.resolved).toEqual([]);
      expect(readIncidents(io).filter((i) => i.state !== 'resolved').map((i) => i.key)).toEqual(['supply-hole:MISSING-LEDGER-HOLE']);
    } finally {
      logSpy.mockRestore();
    }
  });

  test('liveSyncSupplyHoles fails closed when features.sqlite is removed after schedule read succeeds (no TOCTOU)', () => {
    const root = mkdtempSync(join(tmpdir(), 'toctou-ledger-remove-'));
    isolatedRoots.push(root);
    setElanousConfigDir(root);
    writeSchedule('0.4.3', { cutAt: '2026-12-03T00:00:00Z' }, 'OP', root);
    const dbPath = join(root, 'release', 'features.sqlite');

    const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
    const preTime = new Date(Date.now());
    raise(io, { key: 'supply-hole:TOCTOU-HOLE', owner: 'TC', severity: 'P1', clockMin: 30, by: 'WORK-STIMULUS-PULL', detail: 'prior incident before concurrent sqlite removal' }, preTime);

    const futureNow = preTime.getTime() + 75 * ONE_MINUTE;
    const logSpy = spyOn(debug, 'log').mockImplementation(() => {});
    const readSchedulesSpy = spyOn(featureStore, 'readSchedules').mockImplementationOnce((r) => {
      const rows = [{ version: '0.4.3', cutAt: '2026-12-03T00:00:00Z', landBy: null, freezeFrom: null, freezeUntil: null, publishAt: null, rehearsalAt: null, updatedAt: new Date(preTime.getTime()).toISOString(), updatedBy: 'OP' }];
      void r;
      // Unlink features.sqlite immediately after schedule lookup succeeds and before crossVersionStatus runs.
      rmSync(dbPath, { force: true });
      return rows;
    });
    try {
      const baseCtx = liveWorkNextContext(futureNow);
      const cell: BoardCell = mkCell('TOCTOU-HOLE', 'yellow', ['PRE-0401'], {
        updatedAt: new Date(preTime.getTime()).toISOString(),
      });
      const ctx = {
        ...baseCtx,
        working: () => ({ version: '0.4.2', board: '0.4.2', reason: 'board' as const, passed: [], line: '0.4.2 (test)' }),
        cells: () => [cell],
      };

      const res = liveSyncSupplyHoles(new Date(futureNow), { root, io, ctx });
      expect(readSchedulesSpy).toHaveBeenCalledTimes(1);
      expect(ctx.crossVersionStatusFailed?.()).toBe(true);
      expect(logSpy).toHaveBeenCalledWith(
        'pool',
        'cross-version-status-unreadable',
        expect.objectContaining({ error: expect.any(String) }),
      );
      expect(res?.holes).toEqual([]);
      expect(res?.resolved).toEqual([]);
      expect(readIncidents(io).filter((i) => i.state !== 'resolved').map((i) => i.key)).toEqual(['supply-hole:TOCTOU-HOLE']);

      // Direct throwOnMissing contract check + real liveWorkNextDeps workNext invocation in isolated store
      expect(() => crossVersionStatusMap(root, { throwOnMissing: true })).toThrow();
      addItem('0.4.2', { id: 'READY-ON-LIVE-DEPS', title: 'Ready cell on live deps', priority: 'P0', owner: 'TC' });
      const liveDeps = liveWorkNextDeps('HAND-01', {
        version: '0.4.2',
        now: futureNow,
        ctx: {
          ...liveWorkNextContext(futureNow),
          working: () => ({ version: '0.4.2', board: '0.4.2', reason: 'board' as const, passed: [], line: '0.4.2 (test)' }),
          active: () => new Map(),
          openPrs: () => [],
          waitFacts: () => ({ prs: [], receipts: [], verdicts: [] }),
          parkFacts: () => null,
          lanes: () => undefined,
          blocks: () => ({ open: () => [], stateOf: () => ({ blocked: false }) }) as never,
        },
      });
      expect(liveDeps.crossVersionStatus?.().get('READY-ON-LIVE-DEPS')).toBe('yellow');
      expect(workNext('HAND-01', { ...liveDeps, overlapAtClaim: undefined, swap: () => ({ outcome: 'swapped' }), record: () => {}, noteLease: () => ({ ok: true }) })).toMatchObject({
        code: 0,
        cell: { id: 'READY-ON-LIVE-DEPS' },
      });
    } finally {
      readSchedulesSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});
