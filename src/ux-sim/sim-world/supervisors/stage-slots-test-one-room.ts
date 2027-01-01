import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { laneRoomByHost, liveDispatch, loadJobKinds, recordTestStageSignal } from '../../../kit/gate-desk/live.js';
import { hostRoom as stageHostRoom, planStageCap, stageSignals, stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy, withGuardianHeadroom, readStageSignals, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { hostRoom } from '../../../kit/stage-slots/remote-lane.js';
import type { LaneHost } from '../../../kit/stage-slots/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-SLOTS-TEST-ONE-ROOM',
  title: 'Pregate host capacity follows guardian limits',
  async run(ctx) {
    const lane = withGuardianHeadroom(liveStageSlotsPolicy(), () => 0.8, () => 1).stages.test!.remoteLane!;
    const host = { host: 'a', ok: true, why: '', capacity: null, active: 0, ncpu: 18, load1: 10.8 };
    const measured = hostRoom(host, lane);
    const overloaded = hostRoom({ ...host, load1: 19 }, lane);
    const missingLoadHost = { ...host, ncpu: null, load1: null };
    const unmeasured = hostRoom(missingLoadHost, lane);
    const unmeasuredDesk = laneRoomByHost([missingLoadHost], 0.8, 1, () => 100, () => undefined)[0]?.free;
    if (unmeasured !== 4 || unmeasuredDesk !== 1 || unmeasured < unmeasuredDesk)
      return simWorldFailure(JSON.stringify({ unmeasured, unmeasuredDesk }), 'unmeasured desk lower bound');
    ctx.recorder.event('pregate.host-room', { measured, overloaded, unmeasured, unmeasuredDesk });
    if (lane.roomBasis !== 'capacity' || lane.headroom !== 0.8 || lane.overloadLine !== 1 || measured !== 14 || overloaded !== 0 || unmeasured !== 4)
      return simWorldFailure(JSON.stringify({ basis: lane.roomBasis, headroom: lane.headroom, overloadLine: lane.overloadLine, measured, overloaded, unmeasured }), 'pregate host capacity');
    const now = Date.parse('2026-12-15T02:32:00Z');
    const policy = withGuardianHeadroom(liveStageSlotsPolicy(), () => 0.8, () => 1);
    const hosts = [
      { host: 'minim5', ok: true, why: '', capacity: null, active: 0, ncpu: 18, load1: 10.8 },
      { host: 'msb1', ok: true, why: '', capacity: null, active: 0, ncpu: 32, load1: 27.4 },
    ];
    const previous = { stages: { test: { cap: 8, lastGoodCap: 8, changedAt: new Date(now - 60 * 60_000).toISOString() } } };
    const signals = [10, 5, 0].map(m => ({ at: new Date(now - m * 60_000).toISOString(), stage: 'test', waiting: 22, cap: 8, done: 1, refused: {} }));
    const replay = stageSlotsTick({ now, policy, signalRows: signals, prev: previous, hosts: [], testHosts: hosts, ghShareLeft: 1 });
    const deskRoom = laneRoomByHost(hosts, 0.8, 1, () => 100, () => undefined).reduce((sum, h) => sum + h.free, 0);
    ctx.recorder.event('pregate.replay', { cap: replay.testPlan?.cap, laneRoom: replay.testLane?.roomAll, deskRoom });
    if (!(replay.testPlan && replay.testPlan.cap > 8) || replay.testLane?.roomAll !== 39 || deskRoom !== 39 || replay.testLane.roomAll < deskRoom)
      return simWorldFailure(JSON.stringify({ cap: replay.testPlan?.cap, laneRoom: replay.testLane?.roomAll, deskRoom }), 'pregate replay capacity');
    const closedHosts = [{ ...hosts[0]!, host: 'A', load1: 19 }, { ...hosts[1]!, host: 'B' }];
    const skipped: Record<string, string> = {};
    const openRoom = laneRoomByHost(closedHosts, 0.8, 1, () => 100, () => undefined, undefined, skipped, 'pregate');
    const observedRoom = Object.fromEntries([...Object.keys(skipped).map(h => [h, 0] as const), ...openRoom.map(h => [h.host, h.free] as const)]);
    if (skipped.A !== 'overloaded' || observedRoom.A !== 0 || observedRoom.B !== 25)
      return simWorldFailure(JSON.stringify({ skipped, observedRoom }), 'pregate replay closed host');
    const cases: Array<{ name: string; room: Record<string, number>; refused: Record<string, number>; loss: Record<string, number> }> = [
      { name: 'closed', room: observedRoom, refused: {}, loss: { A: 3 } },
      { name: 'open', room: { A: 1, B: 2 }, refused: { 'pregate-timeout': 3 }, loss: {} },
      { name: 'unknown', room: {}, refused: { 'pregate-timeout': 3 }, loss: {} },
    ];
    for (const c of cases) {
      const root = join(ctx.universeRoot, c.name);
      const store = fileDeskStore(join(root, 'gate-desk'), () => now);
      const kinds = loadJobKinds();
      for (let i = 0; i < 4; i++) {
        const pr = String(100 + i);
        const job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr, head: pr.padEnd(40, 'f') } }, now - 120_000).job;
        store.write({ ...job, host: 'A', status: i === 3 ? 'failed' : 'lost', result: { rc: null, why: i === 3 ? 'infra push-failed rc=128' : 'timed out' }, endedAt: new Date(now - 60_000).toISOString() });
      }
      const report = { at: new Date(now).toISOString(), reaped: [], launched: [], queued: {}, running: 0, room: { pregate: 2 }, removed: 0 };
      let wrote: boolean;
      if (c.name === 'closed') {
        submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '200', head: 'd'.repeat(40) } }, now);
        const pass = liveDispatch(root, now, { room: lane => lane === 'pregate' ? Object.entries(c.room).map(([host, free]) => ({ host, free })) : [], laneCap: () => 8, launch: () => null });
        wrote = !pass.skipped;
      } else {
        wrote = recordTestStageSignal(store, report, root, now, 8, c.room);
      }
      const row = readStageSignals(stageSignalsPath(root)).at(-1) as { refused?: Record<string, number>; hostLoss?: Record<string, number> } | undefined;
      ctx.recorder.event('pregate.host-loss', { case: c.name, wrote, row });
      if (!wrote || JSON.stringify(row?.refused) !== JSON.stringify(c.refused) || JSON.stringify(row?.hostLoss ?? {}) !== JSON.stringify(c.loss))
        return simWorldFailure(JSON.stringify({ case: c.name, wrote, row }), 'pregate host loss');
      if (c.name === 'unknown') {
        const unknownTick = stageSlotsTick({ now, policy, signalRows: [row], prev: previous, hosts: [], testHosts: hosts, ghShareLeft: 1 });
        if (JSON.stringify(row?.refused) !== '{"pregate-timeout":3}' || JSON.stringify(row?.hostLoss ?? {}) !== '{}' || unknownTick.testPlan?.cap !== 6)
          return simWorldFailure(JSON.stringify({ row, cap: unknownTick.testPlan?.cap }), 'unknown room must reduce cap');
      }
      if (c.name === 'closed') {
        const held = stageSlotsTick({ now, policy, signalRows: [row], prev: previous, hosts: [], testHosts: closedHosts, ghShareLeft: 1 });
        ctx.recorder.event('pregate.replay-held', { cap: held.testPlan?.cap, closed: held.testLane?.closed, row });
        if (now !== 1797301920000 || signals.length !== 3 || signals.some(s => s.waiting !== 22 || s.cap !== 8) || !(replay.testPlan && replay.testPlan.cap > 8) || replay.testLane?.roomAll !== 39 || deskRoom !== 39 || replay.testLane.roomAll < deskRoom || skipped.A !== 'overloaded' || observedRoom.A !== 0 || observedRoom.B !== 25 || held.testPlan?.cap !== 8 || !held.testLane?.closed.some(h => h.host === 'A') || JSON.stringify(row?.hostLoss) !== '{"A":3}')
          return simWorldFailure(JSON.stringify({ cap: held.testPlan?.cap, lane: held.testLane, row }), 'pregate replay host loss');
      }
    }

    {
      const mainNow = Date.parse('2026-12-15T02:32:00Z');
      const mainPolicy = withGuardianHeadroom(liveStageSlotsPolicy(undefined, { stateRoot: ctx.universeRoot }), () => 0.6, () => 1);
      const mainLane = mainPolicy.stages.test!.remoteLane!;
      const mainHost = (name: string, ncpu: number | null, load1: number | null): LaneHost =>
        ({ host: name, ok: true, why: 'ready', capacity: null, active: 0, ncpu, load1 });
      const rooms = [stageHostRoom(mainHost('minim5', 18, 10.8), mainLane), stageHostRoom(mainHost('msb1', 32, 27.4), mainLane),
        stageHostRoom(mainHost('overloaded', 18, 18.1), mainLane), stageHostRoom(mainHost('unknown', null, null), mainLane)];
      const check = (name: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('pregate.check', { name, actual, expected });
        return JSON.stringify(actual) === JSON.stringify(expected);
      };
      if (!check('capacity-and-unmeasured', [mainLane.roomBasis, ...rooms], ['capacity', 10, 19, 0, 4]))
        return simWorldFailure('capacity and unmeasured host room differ', 'capacity 10,19,0,4');
      const cap = (rows: unknown[], waitingRoom = 29) => planStageCap({ now: mainNow, stage: 'test', policy: mainPolicy.stages.test!,
        signals: stageSignals(rows, 'test'), current: 8, lastChangeAt: null, laneRoom: waitingRoom, ghShareLeft: null });
      const backlog = [10, 5, 0].map(m => ({ at: new Date(mainNow - m * 60_000).toISOString(), stage: 'test', waiting: 22, cap: 8, done: 1, refused: {} }));
      const raised = cap(backlog);
      if (!check('backlog-raises-cap', raised.cap, 10)) return simWorldFailure(`cap ${raised.cap}`, 'cap 10');
      const limited = cap(backlog, 7);
      if (!check('short-room-is-hosts', [limited.cap, limited.blocked], [7, 'host-room'])) return simWorldFailure(`bound ${limited.cap}/${limited.blocked}`, '7 host-room');

      const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
      const sample = (label: string, failedHost: string, room: Array<{ host: string; free: number }>, infra = false) => {
        const root = join(ctx.universeRoot, label);
        const store = fileDeskStore(join(root, 'gate-desk'), () => mainNow);
        for (let i = 0; i < 3; i++) {
          const pr = String(i + 1);
          const job = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr, head: pr.padEnd(40, 'a') } }, mainNow - 120_000).job;
          store.write({ ...job, host: failedHost, status: infra ? 'failed' : 'lost', endedAt: new Date(mainNow - 60_000).toISOString(),
            result: { rc: null, why: infra ? 'infra push-failed' : 'past timeout 15m + grace' } });
        }
        submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '9', head: '9'.repeat(40) } }, mainNow - 1000);
        const report = dispatchOnce(store, kinds, { nowMs: mainNow, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 42,
          room: purpose => purpose === 'pregate' ? room : [] });
        if (!recordTestStageSignal(store, report, root, mainNow, 8)) throw new Error('test signal not written');
        const rows = readStageSignals(stageSignalsPath(root));
        const row = rows.at(-1) as { hostLoss?: Record<string, number>; refused: Record<string, number> };
        return { row, planned: cap(rows) };
      };
      const closed = sample('main-closed', 'a', [{ host: 'b', free: 5 }]);
      if (!check('closed-host-loss', [closed.row.hostLoss, closed.row.refused, closed.planned.cap], [{ a: 3 }, {}, 8]))
        return simWorldFailure(JSON.stringify(closed), 'hostLoss a:3, no conflict, cap 8');
      const open = sample('main-open', 'b', [{ host: 'b', free: 5 }]);
      if (!check('open-host-loss', [open.row.refused, open.planned.cap], [{ 'pregate-timeout': 3 }, 6]))
        return simWorldFailure(JSON.stringify(open), '3 timeouts, cap 6');
      const unknown = sample('main-unknown', 'a', []);
      const infra = sample('main-infra', 'a', [{ host: 'b', free: 5 }], true);
      if (!check('unknown-and-infra', [unknown.row.refused, unknown.planned.cap, infra.row.refused, infra.row.hostLoss ?? null],
        [{ 'pregate-timeout': 3 }, 6, {}, null])) return simWorldFailure(JSON.stringify({ unknown, infra }), 'unknown loses; infra does not');
    }
    return { ok: true };
  },
}];
