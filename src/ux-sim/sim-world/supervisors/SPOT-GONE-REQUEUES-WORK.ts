import assert from 'node:assert/strict';
import { dispatchOnce, finish } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { loadSpotPolicy, nodeWatch } from '../../../res-graphs/spot-workers.js';
import { spotDrain } from '../../../worker/spot-park.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-GONE-REQUEUES-WORK',
  title: 'Unannounced spot loss returns interrupted work as new attempts',
  async run(ctx) {
    const root = ctx.universeRoot;
    const store = liveDeskStore(root);
    const prices = Object.fromEntries(loadSpotPolicy().offers.filter(o => o.provider === 'aws').map(o => [o.id, 0.05]));
    const w = spotWorld(root, { prices, placedBatches: () => ({}),
      stageSlots: () => ({ stages: { land: { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) });
    const deps = () => ({ ...w.deps(), stateRoot: root, deskJobs: () => store.list() });
    try {
      w.setPressure(true);
      await w.walk('guardian-spot-workers', deps());
      const hosts = w.fleet().workers.filter(row => row.state === 'ready').map(row => row.host);
      assert.equal(hosts.length, 3);
      const [first, old] = hosts as [string, string, string];
      // The other machine had already departed, leaving a durable interrupt signal.
      w.cloud[old] = { state: 'terminated', reason: 'instance-terminated-no-capacity' };
      await nodeWatch(deps());
      assert.equal(w.fleet().workers.find(row => row.host === old)?.state, 'gone');
      assert.equal(spotDrain(root, old)?.signal, 'interrupt');
      const ages = [0, 0, 0, 5, 14];
      const jobs = ages.map((hours, i) => {
        const at = new Date(+w.now - hours * 3600_000).toISOString();
        return { schema: 1, key: `check-${i}`, kind: 'pregate-light', by: 'sim', params: {}, attempt: 1,
          host: i < 3 ? first : old, status: 'running', queuedAt: at, updatedAt: at, submittedAt: at,
          remoteRun: { id: `remote-${i}` } as never } as const;
      });
      for (const job of jobs) store.write(job);
      w.cloud[first] = { state: 'terminated', reason: 'instance-terminated-no-capacity' };
      const gone = () => w.fleet().workers.find(row => row.host === first)?.state === 'gone';
      const dying = Object.defineProperty(deps(), 'stateRoot', { get: () => { if (gone()) throw Error('watch killed'); return root; } });
      await assert.rejects(nodeWatch(dying), /watch killed/);
      assert.equal(gone(), true);
      assert.equal(spotDrain(root, first)?.signal, 'interrupt');
      assert.deepEqual(jobs.map(j => [store.read(j.key)?.status, store.read(j.key)?.attempt]),
        [['running', 1], ['running', 1], ['running', 1], ['running', 1], ['running', 1]]);
      const check = () => dispatchOnce(store, loadJobKinds(), { nowMs: +w.now, runnerHost: 'hq',
        spotSignal: h => spotDrain(root, h)?.signal, room: () => [], alive: () => false, kill: () => {}, launch: () => null });
      check();
      const rows = jobs.map(j => store.read(j.key));
      assert.deepEqual(rows.map(j => [j?.status, j?.attempt, j?.host, j?.remoteRun, j?.params.avoid_hosts]), [
        ['queued', 2, undefined, undefined, first], ['queued', 2, undefined, undefined, first],
        ['queued', 2, undefined, undefined, first], ['queued', 2, undefined, undefined, old],
        ['queued', 2, undefined, undefined, old],
      ]);
      assert.equal(store.list().filter(j => j.status === 'running' && (j.host === first || j.host === old)).length, 0);
      for (const j of jobs) finish(store, j.key, 1, { rc: 1 }, +w.now);
      check();
      assert.deepEqual(jobs.map(j => [store.read(j.key)?.status, store.read(j.key)?.attempt]),
        [['queued', 2], ['queued', 2], ['queued', 2], ['queued', 2], ['queued', 2]]);
      ctx.recorder.event('spot.gone.requeued', { hosts: [first, old], jobs: rows });
      return { ok: true };
    } catch (e) {
      return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e));
    } finally { w.restoreEnv(); }
  },
}];