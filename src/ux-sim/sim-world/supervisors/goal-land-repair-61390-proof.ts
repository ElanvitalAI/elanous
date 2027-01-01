// The real desk signal and allocator run against an isolated synthetic fleet.
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveStageSlotsPolicy, readStageSignals, stageSignalsPath, stageSlotsPolicyPath, withGuardianHeadroom } from '../../../kit/stage-slots/live.js';
import { stageSlotsTick, testSignalOf } from '../../../kit/stage-slots/index.js';
import { hostRoom } from '../../../kit/stage-slots/remote-lane.js';
import { fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { laneRoomByHost, loadJobKinds, recordTestStageSignal } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-61390-PROOF',
  title: 'Pregate capacity and losses follow the desk',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'stage-slots.yaml');
    copyFileSync(stageSlotsPolicyPath(), file);
    const policy = withGuardianHeadroom(liveStageSlotsPolicy(file, { stateRoot: ctx.universeRoot }), () => 0.8, () => 1);
    const lane = policy.stages.test!.remoteLane!;
    const hosts = [
      { host: 'minim5', ok: true, why: '', capacity: null, active: 0, ncpu: 18, load1: 10.8 },
      { host: 'msb1', ok: true, why: '', capacity: null, active: 0, ncpu: 32, load1: 27.4 },
    ];
    const allocated = hosts.map(h => hostRoom(h, lane));
    const desk = laneRoomByHost(hosts, 0.8, 1, () => 100, () => undefined).map(h => h.free);
    const overridden = { ...hosts[0]!, load1: 19.8, overloadLine: 1.2 };
    const overrideDesk = laneRoomByHost([overridden], 0.8, 1, () => 100, () => ({ guardian: { capacity: { load_line: 1.2 } } }));
    const now = Date.parse('2026-12-15T02:32:00Z');
    const prev = { at: new Date(now).toISOString(), stages: { test: { cap: 8, prev: 8, changedAt: new Date(now - 60 * 60_000).toISOString(), lastGoodCap: 8 } } } as never;
    const tick = (testHosts: typeof hosts, signalRows: unknown[], demand?: { need: number; ceilingSlots: number; source: string; ageMin: number }) => stageSlotsTick({
      now, policy, signalRows, prev, hosts: testHosts, testHosts, ghShareLeft: 1, ...(demand ? { demand: { test: demand } } : {}),
    });
    const row = (m: number, refused: Record<string, number> = {}) => testSignalOf({ waiting: 22, cap: 8, done: 1, refused }, new Date(now + m * 60_000));
    const grown = tick(hosts, [row(-10), row(-5), row(0)], { need: 8, ceilingSlots: 22, source: 'desk', ageMin: 0 });
    const small = hosts.map((h, i) => ({ ...h, ncpu: 5, load1: i + 1 }));
    const shortage = tick(small, [row(0)], { need: 12, ceilingSlots: 20, source: 'desk', ageMin: 0 });

    const signal = (name: string, failureHost: string, failureWhy: string, closed?: Record<string, string>) => {
      const root = join(ctx.universeRoot, name);
      const store = fileDeskStore(join(root, 'gate-desk'), () => now);
      const kinds = loadJobKinds();
      for (let i = 0; i < 3; i++) {
        const pr = String(101 + i);
        const job = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr, head: pr.padEnd(40, 'a') } }, now - 120_000).job;
        store.write({ ...job, host: failureHost, status: 'failed', endedAt: new Date(now - 60_000).toISOString(), result: { rc: null, why: failureWhy } });
      }
      const report = { at: new Date(now).toISOString(), reaped: [], launched: [], queued: {}, running: 0, room: { pregate: 1 }, removed: 0 };
      if (!recordTestStageSignal(store, report, root, now, 8, closed)) throw new Error('test signal write failed');
      return readStageSignals(stageSignalsPath(root));
    };
    const hotHosts = [{ ...hosts[0]!, load1: 19 }, hosts[1]!];
    const skipped: Record<string, string> = {};
    const hotDesk = laneRoomByHost(hotHosts, 0.8, 1, () => 100, () => undefined, undefined, skipped);
    const local = signal('local', 'minim5', 'timeout', skipped);
    const open = signal('open', 'msb1', 'timeout', skipped);
    const unknown = signal('unknown', 'minim5', 'timeout');
    const infra = signal('infra', 'minim5', 'infra push-failed', skipped);
    const last = (rows: unknown[]) => rows.at(-1) as { hostLoss?: Record<string, number>; refused: Record<string, number> };
    const cases: Array<[string, boolean, unknown]> = [
      ['capacity', lane.roomBasis === 'capacity' && JSON.stringify(allocated) === '[14,25]' && JSON.stringify(desk) === '[14,25]' && hostRoom(overridden, lane) === 14 && overrideDesk[0]?.free === 14, { allocated, desk, overrideDesk, basis: lane.roomBasis }],
      ['raise', grown.testPlan?.cap === 16 && grown.testPlan.blocked !== 'host-room', grown.testPlan],
      ['shortage', shortage.testPlan?.cap === 8 && shortage.testPlan.blocked === 'host-room', shortage.testPlan],
      ['closed-loss', JSON.stringify(last(local).hostLoss) === '{"minim5":3}' && JSON.stringify(last(local).refused) === '{}' && tick(hotHosts, local).testPlan?.cap === 8 && hotDesk.length === 1 && hotDesk[0]?.host === 'msb1', { signal: last(local), plan: tick(hotHosts, local).testPlan, hotDesk }],
      ['open-and-unknown', last(open).refused['pregate-timeout'] === 3 && tick(hosts, open).testPlan?.cap === 6 && last(unknown).refused['pregate-timeout'] === 3 && tick(hosts, unknown).testPlan?.cap === 6 && Object.keys(last(infra).refused).length === 0, { open: last(open), unknown: last(unknown), infra: last(infra) }],
      ['unmeasured', hostRoom({ ...hosts[0]!, load1: null }, lane) === 4, hostRoom({ ...hosts[0]!, load1: null }, lane)],
    ];
    for (const [name, ok, detail] of cases) {
      ctx.recorder.event('one-room-' + name, { ok, detail });
      if (!ok) return simWorldFailure('pregate room mismatch', `${name}: ${JSON.stringify(detail)}`);
    }
    return { ok: true };
  },
}];
