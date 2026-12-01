// HQ-SEAT-REOPEN-LAZY (0.4.3 P2 · HQ-STANDBY-SWITCH §8) —
//   - Full HQ promotion with ~60 seat tabs reopens only coordinators + loop tabs immediately
//   - Hand tabs are deferred and opened lazily on work assignment
//   - Proves simulated full-promotion RTO stays <= 15m (900s) vs > 15m under eager 60-tab reopen
import { describe, expect, test } from 'bun:test';
import { federationUp } from '../federation/up.js';
import { planFederationUp, stepLine, type Observed } from '../federation/up-plan.js';
import { LazySeatReopenRegistry, planLazySeatReopen, type LazySeatDescriptor } from './core.js';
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
});
