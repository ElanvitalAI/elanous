// The shipped trip scene drives the desk, remote workload and receipt reader with fake devices.
import { join } from 'node:path';
import { dispatchOnce, submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldScenarios as trip } from './ONE-MAIN-TRIP-RECEIPTS.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-CELLS-MEASURED-ON-ONE-MAIN-REST-REMAINING',
  title: 'Main trip refuses unknown scene results',
  async run(ctx) {
    const result = await trip[0]!.run(ctx);
    if (!result.ok) return simWorldFailure(`Main trip regression: ${result.diff ?? 'failed'}`);
    const store = liveDeskStore(join(ctx.universeRoot, 'second-host'));
    const kinds = loadJobKinds(), now = Date.UTC(2026, 11, 25);
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: {
      pr: '1526', head: 'a'.repeat(40), on_main: 'b'.repeat(40), merged: 'true', avoid_hosts: 'server-a',
    } }, now).job;
    store.write({ ...job, mainMeasurements: [{ host: 'SERVER-A' }] } as Job);
    const launched: string[] = [];
    const dispatch = (secondFree: number) => dispatchOnce(store, kinds, {
      nowMs: now + 60 * 60 * 1000, runnerHost: 'hq', alive: () => true, kill: () => {},
      room: () => [{ host: 'server-a', free: 4 }, { host: 'server-b', free: secondFree }],
      registryHosts: () => new Set(['server-a', 'server-b']),
      launch: j => { launched.push(j.host!); return 123; },
    });
    dispatch(0);
    if (JSON.stringify(launched) !== '[]' || store.read(job.key)?.status !== 'queued') return simWorldFailure('The first server was selected again after avoidance expired');
    dispatch(4);
    if (JSON.stringify(launched) !== '["server-b"]') return simWorldFailure('The distinct second server was not selected');
    const riderStore = liveDeskStore(join(ctx.universeRoot, 'claimed-rider'));
    const leader = submit(riderStore, kinds, { kind: 'pregate-light', by: 'JUDGE', params: {
      pr: '1600', head: 'c'.repeat(40), on_main: 'b'.repeat(40), merged: 'true',
    } }, now).job;
    const rider = submit(riderStore, kinds, { kind: 'pregate-light', by: 'JUDGE', params: {
      pr: '1601', head: 'd'.repeat(40), on_main: 'b'.repeat(40), merged: 'true',
    } }, now).job;
    riderStore.write({ ...leader, status: 'running', host: 'server-a', startedAt: new Date(now).toISOString(),
      remoteRun: { id: 'active', delta: null }, riders: [{ key: rider.key, pr: '1601', head: rider.params.head! }] });
    const riderLaunches: string[] = [];
    const dispatchRider = () => dispatchOnce(riderStore, kinds, {
      nowMs: now + 1000, runnerHost: 'hq', alive: () => true, kill: () => {},
      room: () => [{ host: 'server-b', free: 4 }], registryHosts: () => new Set(['server-a', 'server-b']),
      launch: j => { riderLaunches.push(j.key); return 123; },
    });
    dispatchRider(); dispatchRider();
    if (JSON.stringify(riderLaunches) !== '[]' || riderStore.read(rider.key)?.status !== 'queued') return simWorldFailure('A claimed rider was dispatched while its trip was running');
    riderStore.write({ ...riderStore.read(leader.key)!, status: 'failed' });
    dispatchRider();
    if (JSON.stringify(riderLaunches) !== JSON.stringify([rider.key])) return simWorldFailure('A rider was not released after its trip failed');
    return { ok: true };
  },
}];
