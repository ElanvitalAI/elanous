// HQ-SEAT-REOPEN-LAZY (0.4.3 P2 · HQ-STANDBY-SWITCH §8) —
//   - Full HQ promotion with ~60 seat tabs reopens only coordinators + loop tabs immediately
//   - Hand tabs are deferred and opened lazily on work assignment
//   - Proves simulated full-promotion RTO stays <= 15m (900s) vs > 15m under eager 60-tab reopen
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { federationUp } from '../federation/up.js';
import { planFederationUp, stepLine, type Observed } from '../federation/up-plan.js';
import { withSimClock } from '../ux-sim/fake-clock.js';
import {
  commitLazySeatReopenDelta,
  LazySeatReopenRegistry,
  lazyReopenStatePath,
  loadLazySeatReopenRegistry,
  planLazySeatReopen,
  withLazyDirLock,
  type LazySeatDescriptor,
} from './core.js';
import { openSeat } from './seat-open.js';
import type { SeatConfig, WorkspaceConfig } from './workspace-config.js';

function buildSixtyTabFederation(): { config: WorkspaceConfig; seats: LazySeatDescriptor[]; coords: string[]; workers: string[] } {
  const coords = ['COORD-1', 'COORD-2', 'COORD-3', 'COORD-4', 'COORD-5', 'COORD-6'];
  const loops = ['loop-alpha', 'loop-beta', 'loop-gamma', 'loop-delta', 'loop-eps', 'loop-zeta'];
  const workerCount = 48; // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §8 (~60 tabs total: 6 coord + 6 loop + 48 hand)
  const singleParallel = 1; // 출처: src/els/workspace-config.ts

  const seatsMap: Record<string, SeatConfig> = {};
  const workers: string[] = [];
  const descriptors: LazySeatDescriptor[] = [];

  for (const id of coords) {
    seatsMap[id] = {
      id,
      role: 'coordinator',
      runtime: 'eln',
      host: 'local',
      cwd: `/tmp/seats/${id}`,
      title: id,
      tags: [],
      capabilities: [],
      languages: [],
      max_parallel: singleParallel,
      remote: { allowed: false },
    };
    descriptors.push({ seatId: id, kind: 'coordinator', space: 'LEAD', host: 'local' });
  }
  for (const loopId of loops) {
    descriptors.push({ seatId: loopId, kind: 'loop', space: 'LOOPS', host: 'local' });
  }
  for (let i = 1; i <= workerCount; i += 1) {
    const id = `WORKER-${String(i).padStart(2, '0')}`;
    workers.push(id);
    seatsMap[id] = {
      id,
      role: 'hand',
      runtime: 'eln',
      host: 'local',
      cwd: `/tmp/seats/${id}`,
      title: id,
      tags: [],
      capabilities: [],
      languages: [],
      max_parallel: singleParallel,
      remote: { allowed: false },
    };
    descriptors.push({ seatId: id, kind: 'hand', space: 'POOL', host: 'local' });
  }

  const loopsMap: Record<string, { readonly space: string }> = {};
  for (const l of loops) loopsMap[l] = { space: 'LOOPS' };

  const config: WorkspaceConfig = {
    version: 1,
    root: '/tmp/hq',
    hq: { coordinator: 'COORD-1' },
    hosts: {},
    seats: seatsMap,
    spaces: {
      LEAD: { coordinator: 'COORD-1', seats: coords },
      POOL: { coordinator: 'COORD-1', seats: workers },
      LOOPS: { coordinator: 'COORD-1', seats: [] },
    },
    loops: loopsMap,
  };
  return { config, seats: descriptors, coords, workers };
}

describe('HQ-SEAT-REOPEN-LAZY', () => {
  test('sim: 60-tab full promotion reopens only coordinators + loops immediately (RTO <= 15m) and opens hands lazily on assign', async () => {
    const { config, seats, coords } = buildSixtyTabFederation();
    const perTabSec = 18; // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §8 (60 tabs * 18s = 1080s eager tab reopen)
    const leaseAndServicesSec = 360; // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §8 (5m TTL + 1m mirror/services)
    const rtoTargetSec = 900; // 출처: 내부 문서 `HQ-STANDBY-SWITCH` §1 (RTO <= 15m)

    // 1. Core lazy reopen partition cuts full promotion RTO from > 15m down to <= 15m.
    const plan = planLazySeatReopen(seats, { perTabOpenSeconds: perTabSec });
    expect(plan.immediate).toHaveLength(12); // 6 coordinators + 6 loops
    expect(plan.deferred).toHaveLength(48); // 48 hand tabs deferred
    expect(leaseAndServicesSec + plan.eagerEstimatedSeconds).toBeGreaterThan(rtoTargetSec);
    expect(leaseAndServicesSec + plan.lazyEstimatedSeconds).toBeLessThanOrEqual(rtoTargetSec);

    // 2. federationUp with lazyHands=true opens only coordinators & loop views, deferring all 48 hands.
    const observed: Observed = {
      localHost: 'standby-node',
      services: {},
      tickDriver: true,
      loops: Object.fromEntries(
        Object.keys(config.loops!).map((id) => [id, { registered: true, state: 'alive', ageMin: 1, names: [] }]),
      ),
      workspaces: [],
      panes: [],
    };
    const steps = planFederationUp(config, observed, { keepSpaces: [], lazyHands: true });
    const deferredSteps = steps.filter((s) => s.kind === 'seat' && s.action === 'defer');
    const immediateSeatSteps = steps.filter((s) => s.kind === 'seat' && (s.action === 'open' || s.action === 'reopen'));
    expect(deferredSteps).toHaveLength(48);
    expect(immediateSeatSteps.map((s) => (s.kind === 'seat' ? s.seat : '')).sort()).toEqual([...coords].sort());
    expect(stepLine(deferredSteps[0]!)).toContain('defer');
    expect(stepLine(deferredSteps[0]!)).toContain('open on assignment');

    const openedSeats: string[] = [];
    const openedLoops: string[] = [];
    const upResult = await federationUp(config, {
      observe: async () => observed,
      registerLoop: async () => null,
      openLoopView: async (agent) => { openedLoops.push(agent); return null; },
      openSeat: async (step) => { openedSeats.push(step.seat); return null; },
      moveTab: async () => null,
      closePane: async () => null,
      closeSpace: async () => null,
      print: () => {},
    }, { policy: { keepSpaces: [], lazyHands: true } });

    expect(upResult.exitCode).toBe(0);
    expect(openedLoops).toHaveLength(6);
    expect(openedSeats.sort()).toEqual([...coords].sort());

    // 3. LazySeatReopenRegistry opens hands strictly on demand when assigned work (idempotent).
    const registry = new LazySeatReopenRegistry();
    registry.registerDeferred(plan.deferred);
    expect(registry.pendingCount()).toBe(48);
    expect(registry.isDeferred('WORKER-01')).toBe(true);

    const demandOpened: string[] = [];
    const first = await registry.ensureOpenOnAssign('WORKER-01', (seat) => {
      demandOpened.push(seat.seatId);
      return `pane-${seat.seatId}`;
    });
    expect(first).toEqual({ opened: true, alreadyOpen: false, result: 'pane-WORKER-01' });
    expect(registry.isOpened('WORKER-01')).toBe(true);
    expect(registry.isDeferred('WORKER-01')).toBe(false);
    expect(registry.pendingCount()).toBe(47);

    // Repeat assignment does NOT reopen an already-open hand tab.
    const repeat = await registry.ensureOpenOnAssign('WORKER-01', (seat) => {
      demandOpened.push(seat.seatId);
      return `pane-${seat.seatId}`;
    });
    expect(repeat).toEqual({ opened: false, alreadyOpen: true });
    expect(demandOpened).toEqual(['WORKER-01']);
  });

  test('sim-world: full 60-seat promotion logs timestamps and opened tab list with RTO <= 15m', async () => {
    const { config, seats, coords } = buildSixtyTabFederation();
    const perTabSec = 18;
    const leaseAndServicesSec = 360;
    const rtoTargetSec = 900;
    const promotionStartMs = Date.parse('2026-12-01T12:00:00.000Z');

    await withSimClock(promotionStartMs, async (clock) => {
      const registry = new LazySeatReopenRegistry({ now: () => clock.now(), startedAtMs: promotionStartMs });

      // Simulate lease expiry + mirror apply + core services start (360s)
      clock.tick(leaseAndServicesSec * 1_000);

      const observed: Observed = {
        localHost: 'standby-node',
        services: {},
        tickDriver: true,
        loops: Object.fromEntries(
          Object.keys(config.loops!).map((id) => [id, { registered: true, state: 'alive', ageMin: 1, names: [] }]),
        ),
        workspaces: [],
        panes: [],
      };

      const upResult = await federationUp(config, {
        observe: async () => observed,
        registerLoop: async () => null,
        openLoopView: async () => {
          clock.tick(perTabSec * 1_000);
          return null;
        },
        openSeat: async () => {
          clock.tick(perTabSec * 1_000);
          return null;
        },
        moveTab: async () => null,
        closePane: async () => null,
        closeSpace: async () => null,
        print: () => {},
        now: () => new Date(clock.now()),
      }, { policy: { keepSpaces: [], lazyHands: true }, lazyRegistry: registry });

      expect(upResult.exitCode).toBe(0);
      expect(upResult.deferred).toBe(48);

      // Snapshot execution record populated directly by federationUp right after promotion completes
      const postPromotion = upResult.lazyRecord!;
      expect(postPromotion.startedAtIso).toBe('2026-12-01T12:00:00.000Z');
      expect(postPromotion.rtoSeconds).toBe(leaseAndServicesSec + 12 * perTabSec); // 576s <= 900s (15m)
      expect(postPromotion.rtoSeconds).toBeLessThanOrEqual(rtoTargetSec);
      expect(postPromotion.immediateTabs).toHaveLength(12);
      expect(postPromotion.onAssignTabs).toHaveLength(0);
      expect(postPromotion.deferredTabs).toHaveLength(48);
      expect(postPromotion.openedTabs).toEqual(expect.arrayContaining(coords));
      expect(postPromotion.events.every((e) => e.openedAtIso.startsWith('2026-12-01T12:'))).toBe(true);

      // Later, assign work to two hand tabs — only those two open lazily with assignment timestamps
      clock.tick(60_000);
      await registry.ensureOpenOnAssign('WORKER-01', (s) => `pane-${s.seatId}`);
      clock.tick(30_000);
      await registry.ensureOpenOnAssign('WORKER-17', (s) => `pane-${s.seatId}`);

      const afterAssign = registry.executionRecord(promotionStartMs, clock.now());
      expect(afterAssign.onAssignTabs).toEqual(['WORKER-01', 'WORKER-17']);
      expect(afterAssign.openedTabs).toHaveLength(14);
      expect(afterAssign.deferredTabs).toHaveLength(46);
      const worker01Event = afterAssign.events.find((e) => e.seatId === 'WORKER-01');
      const worker17Event = afterAssign.events.find((e) => e.seatId === 'WORKER-17');
      expect(worker01Event?.phase).toBe('on-assign');
      expect(worker17Event?.phase).toBe('on-assign');
      expect(worker17Event!.openedAtMs - worker01Event!.openedAtMs).toBe(30_000);
    });
  });

  test('전체 승격 지연 열기: 탭 열기 실패·동시 손 탭 배정·승격 후 재기동이 실행 기록에 정확히 남는다', async () => {
    const { seats } = buildSixtyTabFederation();
    const promotionStartMs = Date.parse('2026-12-02T00:00:00.000Z');

    await withSimClock(promotionStartMs, async (clock) => {
      const plan = planLazySeatReopen(seats, { perTabOpenSeconds: 18 });
      const reg = new LazySeatReopenRegistry({ now: () => clock.now() });
      reg.registerDeferred(plan.deferred);
      for (const s of plan.immediate) reg.recordImmediateOpened(s);

      // 1. Tab open failure injection: failure is recorded in executionRecord().failures, hand remains deferred for retry.
      clock.tick(10_000);
      await expect(reg.ensureOpenOnAssign('WORKER-03', async () => {
        throw new Error('pty spawn ENOSPC');
      })).rejects.toThrow('pty spawn ENOSPC');
      expect(reg.isDeferred('WORKER-03')).toBe(true);
      expect(reg.isOpened('WORKER-03')).toBe(false);
      const afterFail = reg.executionRecord(promotionStartMs, clock.now());
      expect(afterFail.failures).toHaveLength(1);
      expect(afterFail.failures[0]).toMatchObject({
        seatId: 'WORKER-03',
        phase: 'on-assign',
        error: 'pty spawn ENOSPC',
      });

      // Retry succeeds and corresponds cleanly.
      clock.tick(5_000);
      await reg.ensureOpenOnAssign('WORKER-03', () => 'pane-WORKER-03');

      // 2. Concurrent hand tab assignments (same seat x2 + sibling seats): 1:1 open without duplicate tab creation.
      clock.tick(10_000);
      const openCalls: string[] = [];
      const [dupA, dupB, w05, w06] = await Promise.all([
        reg.ensureOpenOnAssign('WORKER-04', async (s) => {
          await Promise.resolve();
          openCalls.push(s.seatId);
          return `pane-${s.seatId}`;
        }),
        reg.ensureOpenOnAssign('WORKER-04', async (s) => {
          await Promise.resolve();
          openCalls.push(s.seatId);
          return `pane-${s.seatId}`;
        }),
        reg.ensureOpenOnAssign('WORKER-05', async (s) => {
          await Promise.resolve();
          openCalls.push(s.seatId);
          return `pane-${s.seatId}`;
        }),
        reg.ensureOpenOnAssign('WORKER-06', async (s) => {
          await Promise.resolve();
          openCalls.push(s.seatId);
          return `pane-${s.seatId}`;
        }),
      ]);
      expect(openCalls.filter((id) => id === 'WORKER-04')).toHaveLength(1);
      expect(dupA.opened !== dupB.opened).toBe(true);
      expect(dupA.alreadyOpen !== dupB.alreadyOpen).toBe(true);
      expect(w05.opened).toBe(true);
      expect(w06.opened).toBe(true);

      // Concurrent open failure propagates to both callers and keeps seat deferred.
      const failResults = await Promise.allSettled([
        reg.ensureOpenOnAssign('WORKER-08', async () => {
          await Promise.resolve();
          throw new Error('concurrent open BOOM');
        }),
        reg.ensureOpenOnAssign('WORKER-08', async () => {
          await Promise.resolve();
          return 'should-not-run';
        }),
      ]);
      expect(failResults[0]?.status).toBe('rejected');
      expect(failResults[1]?.status).toBe('rejected');
      expect(reg.isDeferred('WORKER-08')).toBe(true);

      const recBeforeRestart = reg.executionRecord(promotionStartMs, clock.now());
      expect(recBeforeRestart.onAssignTabs).toEqual(['WORKER-03', 'WORKER-04', 'WORKER-05', 'WORKER-06']);
      expect(recBeforeRestart.assignments.filter((a) => a.outcome === 'opened').map((a) => a.seatId)).toEqual([
        'WORKER-03',
        'WORKER-04',
        'WORKER-05',
        'WORKER-06',
      ]);

      // 3. Post-promotion restart normalizes mixed-case openedIds and preserves deferred sets.
      clock.tick(15_000);
      const snap = reg.snapshot();
      const restored = LazySeatReopenRegistry.restore(
        { ...snap, openedIds: snap.openedIds.map((id, i) => (i === 0 ? ` ${id.toLowerCase()} ` : id)) },
        { now: () => clock.now() },
      );
      expect(restored.isOpened('WORKER-04')).toBe(true);
      expect(restored.isDeferred('WORKER-07')).toBe(true);
      const alreadyRes = await restored.ensureOpenOnAssign('WORKER-04', () => 'should-not-run');
      expect(alreadyRes).toEqual({ opened: false, alreadyOpen: true });
      const lazyAfterRestart = await restored.ensureOpenOnAssign('WORKER-07', (s) => `pane-${s.seatId}`);
      expect(lazyAfterRestart).toEqual({ opened: true, alreadyOpen: false, result: 'pane-WORKER-07' });

      const finalRec = restored.executionRecord(promotionStartMs, clock.now());
      expect(finalRec.restarts).toHaveLength(1);
      expect(finalRec.restarts[0]?.preservedOpenedCount).toBe(16); // 12 immediate + 4 assigned
      expect(finalRec.restarts[0]?.preservedDeferredCount).toBe(44);
      expect(finalRec.onAssignTabs).toEqual(['WORKER-03', 'WORKER-04', 'WORKER-05', 'WORKER-06', 'WORKER-07']);
    });
  });

  test('production path: federationUp(lazyHands) persists snapshot and openSeat triggers single lazy reopen & failure logging', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'lazy-reopen-prod-'));
    try {
      const stateRoot = join(tmp, 'seat-state');
      const seatsDir = join(tmp, 'seats');
      mkdirSync(join(seatsDir, 'COORD-1'), { recursive: true });
      mkdirSync(join(seatsDir, 'HAND-01'), { recursive: true });
      mkdirSync(join(seatsDir, 'HAND-02'), { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      writeFileSync(
        join(tmp, 'federation.yaml'),
        [
          'version: 1',
          `root: ${tmp}`,
          'hosts: {}',
          'spaces:',
          '  OP: { coordinator: COORD-1, seats: [COORD-1] }',
          '  HND: { coordinator: COORD-1, seats: [HAND-01, HAND-02] }',
          'seats:',
          '  COORD-1: { runtime: eln, role: coordinator }',
          '  HAND-01: { runtime: eln, role: hand }',
          '  HAND-02: { runtime: eln, role: hand }',
          '',
        ].join('\n'),
        'utf8',
      );
      const config: WorkspaceConfig = {
        version: 1,
        root: tmp,
        hosts: {},
        spaces: {
          OP: { coordinator: 'COORD-1', seats: ['COORD-1'] },
          HND: { coordinator: 'COORD-1', seats: ['HAND-01', 'HAND-02'] },
        },
        seats: {
          'COORD-1': {
            id: 'COORD-1', role: 'coordinator', runtime: 'eln', host: 'local', cwd: join(seatsDir, 'COORD-1'),
            title: 'COORD-1', tags: [], capabilities: [], languages: [], max_parallel: 1, remote: { allowed: false },
          },
          'HAND-01': {
            id: 'HAND-01', role: 'hand', runtime: 'eln', host: 'local', cwd: join(seatsDir, 'HAND-01'),
            title: 'HAND-01', tags: [], capabilities: [], languages: [], max_parallel: 1, remote: { allowed: false },
          },
          'HAND-02': {
            id: 'HAND-02', role: 'hand', runtime: 'eln', host: 'local', cwd: join(seatsDir, 'HAND-02'),
            title: 'HAND-02', tags: [], capabilities: [], languages: [], max_parallel: 1, remote: { allowed: false },
          },
        },
      };
      const lazyPath = lazyReopenStatePath(stateRoot);
      const immediateOpened: string[] = [];
      const up = await federationUp(config, {
        observe: async () => ({
          localHost: 'local',
          services: {},
          tickDriver: true,
          loops: {},
          workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'HND' }],
          panes: [],
        }),
        registerLoop: async () => null,
        openLoopView: async () => null,
        openSeat: async (step) => {
          immediateOpened.push(step.seat);
          return null;
        },
        moveTab: async () => null,
        closePane: async () => null,
        closeSpace: async () => null,
        print: () => {},
      }, { policy: { keepSpaces: [], lazyHands: true }, lazyStatePath: lazyPath, sessionKey: 'boot-1' });

      expect(up.exitCode).toBe(0);
      expect(up.deferred).toBe(2);
      expect(immediateOpened).toEqual(['COORD-1']);
      expect(up.lazyRecord?.immediateTabs).toEqual(['COORD-1']);
      expect(up.lazyRecord?.deferredTabs).toEqual(['HAND-01', 'HAND-02']);

      // Concurrent openSeat on deferred HAND-01 creates exactly one pane and records on-assign open.
      let newCalls = 0;
      const livePanes: { seat: string; state: string; pane: string; ptyId: string; address: string }[] = [];
      const fakeEls = async (req: { op: string; title?: string }) => {
        if (req.op === 'ls') return { exitCode: 0, message: JSON.stringify({ panes: livePanes, workspaces: [{ name: 'HND' }] }) };
        if (req.op === 'new') {
          newCalls++;
          await Promise.resolve();
          const row = { seat: 'HAND-01', state: 'running', pane: 'pane-h01', ptyId: 'pty-h01', address: 'HND/HAND-01' };
          livePanes.push(row);
          return { exitCode: 0, message: JSON.stringify({ pane: 'pane-h01', address: 'HND/HAND-01', existing: false }) };
        }
        return { exitCode: 1, message: 'unsupported' };
      };
      const [resA, resB] = await Promise.all([
        openSeat('HAND-01', stateRoot, fakeEls as Parameters<typeof openSeat>[2]),
        openSeat('HAND-01', stateRoot, fakeEls as Parameters<typeof openSeat>[2]),
      ]);
      expect(resA.exitCode).toBe(0);
      expect(resB.exitCode).toBe(0);
      expect(newCalls).toBe(1);

      // Failed openSeat on deferred HAND-02 records failure and keeps HAND-02 deferred.
      const failEls = async (req: { op: string }) => {
        if (req.op === 'ls') return { exitCode: 0, message: JSON.stringify({ panes: livePanes, workspaces: [{ name: 'HND' }] }) };
        return { exitCode: 1, message: 'spawn quota exhausted' };
      };
      const failRes = await openSeat('HAND-02', stateRoot, failEls as Parameters<typeof openSeat>[2]);
      expect(failRes.exitCode).toBe(1);

      // Already-open immediate coordinator COORD-1 logs an already-open assignment without inflating restarts.
      livePanes.push({ seat: 'COORD-1', state: 'running', pane: 'pane-c1', ptyId: 'pty-c1', address: 'OP/COORD-1' });
      const coordRes = await openSeat('COORD-1', stateRoot, failEls as Parameters<typeof openSeat>[2]);
      expect(coordRes.exitCode).toBe(0);

      // Repeated idempotent federationUp within same session does NOT forge restarts and preserves concurrent opens.
      const repeatUp = await federationUp(config, {
        observe: async () => ({
          localHost: 'local',
          services: {},
          tickDriver: true,
          loops: {},
          workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'HND' }],
          panes: [{ host: 'local', workspace: 'OP', tab: 't1', pane: 'pane-c1', seat: 'COORD-1', state: 'running' }],
        }),
        registerLoop: async () => null,
        openLoopView: async () => null,
        openSeat: async () => null,
        moveTab: async () => null,
        closePane: async () => null,
        closeSpace: async () => null,
        print: () => {},
      }, { policy: { keepSpaces: [], lazyHands: true }, lazyStatePath: lazyPath, sessionKey: 'boot-1' });
      expect(repeatUp.lazyRecord?.restarts).toHaveLength(0);

      // Process restart boundary (new sessionKey) records exactly 1 restart and preserves opened/deferred sets.
      const restartUp = await federationUp(config, {
        observe: async () => ({
          localHost: 'local',
          services: {},
          tickDriver: true,
          loops: {},
          workspaces: [{ id: 'w1', name: 'OP' }, { id: 'w2', name: 'HND' }],
          panes: [{ host: 'local', workspace: 'OP', tab: 't1', pane: 'pane-c1', seat: 'COORD-1', state: 'running' }],
        }),
        registerLoop: async () => null,
        openLoopView: async () => null,
        openSeat: async () => null,
        moveTab: async () => null,
        closePane: async () => null,
        closeSpace: async () => null,
        print: () => {},
      }, { policy: { keepSpaces: [], lazyHands: true }, lazyStatePath: lazyPath, sessionKey: 'boot-2' });
      expect(restartUp.lazyRecord?.restarts).toHaveLength(1);

      // Exited pane recovery: previously opened HAND-01 disappears from live panes -> openSeat reopens it cleanly.
      livePanes.splice(livePanes.findIndex((p) => p.seat === 'HAND-01'), 1);
      const reopenRes = await openSeat('HAND-01', stateRoot, fakeEls as Parameters<typeof openSeat>[2]);
      expect(reopenRes.exitCode).toBe(0);
      expect(newCalls).toBe(2);

      // Sequential openSeat loads must NOT synthesize extra restart events.
      const nonRestartView = loadLazySeatReopenRegistry(lazyPath, { recordRestart: false });
      expect(nonRestartView?.executionRecord().restarts).toHaveLength(1);

      const rec = nonRestartView!.executionRecord();
      expect(rec.onAssignTabs).toEqual(['HAND-01', 'HAND-01']);
      expect(rec.deferredTabs).toEqual(['HAND-02']);
      expect(rec.failures).toHaveLength(1);
      expect(rec.failures[0]).toMatchObject({ seatId: 'HAND-02', phase: 'on-assign', error: 'spawn quota exhausted' });
      expect(rec.assignments.some((a) => a.seatId === 'COORD-1' && a.outcome === 'already-open')).toBe(true);

      // Pre-spawn validation failure logs to failures and preserves deferred state.
      const badLsEls = async () => ({ exitCode: 1, message: 'els daemon unavailable' });
      const badLsRes = await openSeat('HAND-02', stateRoot, badLsEls as Parameters<typeof openSeat>[2]);
      expect(badLsRes.exitCode).toBe(1);
      const afterBadLs = loadLazySeatReopenRegistry(lazyPath, { recordRestart: false });
      expect(afterBadLs?.executionRecord().failures.some((f) => f.seatId === 'HAND-02' && f.error === 'els daemon unavailable')).toBe(true);

      // Concurrent commitLazySeatReopenDelta: stale peer snapshot cannot resurrect a requeued exited seat.
      const peerStaleView = loadLazySeatReopenRegistry(lazyPath, { recordRestart: false })!;
      const exitedRequeueView = loadLazySeatReopenRegistry(lazyPath, { recordRestart: false })!;
      exitedRequeueView.requeueExited({ seatId: 'HAND-01', kind: 'hand', space: 'HND', host: 'local' });
      await commitLazySeatReopenDelta(lazyPath, {
        events: exitedRequeueView.snapshot().events.length,
        failures: exitedRequeueView.snapshot().failures.length,
        assignments: exitedRequeueView.snapshot().assignments.length,
        restarts: exitedRequeueView.snapshot().restarts.length,
      }, exitedRequeueView);
      peerStaleView.recordFailed({ seatId: 'HAND-02', kind: 'hand', space: 'HND', host: 'local' }, 'on-assign', 'peer-error');
      const mergedAfterPeer = await commitLazySeatReopenDelta(lazyPath, {
        events: peerStaleView.snapshot().events.length,
        failures: peerStaleView.snapshot().failures.length - 1,
        assignments: peerStaleView.snapshot().assignments.length,
        restarts: peerStaleView.snapshot().restarts.length,
      }, peerStaleView);
      expect(mergedAfterPeer.merged.openedIds).not.toContain('HAND-01');
      expect(mergedAfterPeer.merged.deferred.some((d) => d.seatId === 'HAND-01')).toBe(true);

      // withLazyDirLock refuses to steal a live PID's lock and removes a dead PID's lock.
      const liveLock = join(tmp, 'live.lock');
      mkdirSync(liveLock, { recursive: true });
      writeFileSync(join(liveLock, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'other-owner', atMs: 0 }), 'utf8');
      await expect(withLazyDirLock(liveLock, () => 'never', { waitMs: 40 })).rejects.toThrow('lazy reopen lock timed out');
      rmSync(liveLock, { recursive: true, force: true });

      const deadLock = join(tmp, 'dead.lock');
      mkdirSync(deadLock, { recursive: true });
      writeFileSync(join(deadLock, 'owner.json'), JSON.stringify({ pid: 99999999, token: 'dead', atMs: 0 }), 'utf8');
      expect(await withLazyDirLock(deadLock, () => 'reclaimed')).toBe('reclaimed');

      // Failure to persist lazy-reopen snapshot propagates to federationUp exitCode.
      const badLazyPath = join(tmp, 'file-as-dir', 'lazy-reopen.json');
      writeFileSync(join(tmp, 'file-as-dir'), 'not-a-directory', 'utf8');
      const saveFailUp = await federationUp(config, {
        observe: async () => ({ localHost: 'local', services: {}, tickDriver: true, loops: {}, workspaces: [], panes: [] }),
        registerLoop: async () => null,
        openLoopView: async () => null,
        openSeat: async () => null,
        moveTab: async () => null,
        closePane: async () => null,
        closeSpace: async () => null,
        print: () => {},
      }, { policy: { keepSpaces: [], lazyHands: true }, lazyStatePath: badLazyPath });
      expect(saveFailUp.exitCode).toBe(1);
      expect(saveFailUp.failed).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
