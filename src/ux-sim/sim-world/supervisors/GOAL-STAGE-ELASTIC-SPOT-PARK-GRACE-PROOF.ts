import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, finish } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { loadSpotPolicy, nodeFacts, nodeGuard, nodeWatch, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotDrain } from '../../../worker/spot-park.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-STAGE-ELASTIC-SPOT-PARK-GRACE-PROOF',
  title: 'Scale-in waits for three HQ receipts; an AWS notice, or an end nobody announced, retries once in the watcher tick',
  async run(ctx) {
    for (const mode of ['park', 'interrupt', 'gone', 'gone-crash'] as const) {
      const root = join(ctx.universeRoot, mode);
      const store = liveDeskStore(root);
      let localRoom = 5;
      const prices = Object.fromEntries(loadSpotPolicy().offers.filter(o => o.provider === 'aws').map(o => [o.id, 0.05]));
      const w = spotWorld(root, { prices, placedBatches: () => ({}),
        stageSlots: () => ({ stages: { land: { cap: 8, localRoom, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) });
      const deps = () => ({ ...w.deps(), stateRoot: root, deskJobs: () => store.list() });
      const scale = () => w.walk('guardian-spot-workers', deps());
      try {
        w.setPressure(true);
        await scale();
        const hosts = w.fleet().workers.filter(row => row.state === 'ready').map(row => row.host);
        assert.equal(hosts.length, 3);
        const at = w.now.toISOString();
        const receipt = (key: string) => {
          const dir = join(store.root, 'receipts', key);
          mkdirSync(dir, { recursive: true });
          const path = join(dir, 'receipt.json');
          writeFileSync(path, JSON.stringify({ key }));
          return path;
        };
        const jobs = hosts.map((host, i) => ({ schema: 1, key: 'work-' + i, kind: 'pregate-light', by: 'sim',
          params: {}, attempt: 1, host, status: 'running', queuedAt: at, updatedAt: at, submittedAt: at } as const));
        for (const job of jobs) store.write(job);
        const first = jobs[0]!;
        if (mode === 'gone' || mode === 'gone-crash') {
          // The end nobody announced: a check-only spot holds no key to send the notice. A remote run keeps the desk from timing the job out.
          const { host, key } = first;
          store.write({ ...first, remoteRun: { id: 'remote-0' } as never });
          w.cloud[host] = { state: 'terminated', reason: 'instance-terminated-no-capacity' };
          const gone = () => w.fleet().workers.find(row => row.host === host)?.state === 'gone';
          if (mode === 'gone') await w.walk('guardian-spot-watch', deps());
          else {
            // The watch dies between saving «gone» and its sweep: the first read after the save never returns.
            const dying = Object.defineProperty(deps(), 'stateRoot', { get: () => { if (gone()) throw Error('watch killed'); return root; } });
            await assert.rejects(nodeWatch(dying), /watch killed/);
            assert.deepEqual([store.read(key)?.status, store.read(key)?.attempt], ['running', 1]);
            await w.walk('guardian-spot-watch', deps()); // a gone row is never watched again
            assert.equal(store.read(key)?.status, 'running');
            dispatchOnce(store, loadJobKinds(), { nowMs: +w.now, runnerHost: 'hq', spotSignal: h => spotDrain(root, h)?.signal,
              room: () => [], alive: () => false, kill: () => {}, launch: () => null });
          }
          assert.equal(gone(), true);
          const back = store.read(key)!;
          assert.deepEqual([back.status, back.attempt, back.host, back.remoteRun, back.params.avoid_hosts], ['queued', 2, undefined, undefined, host]);
          finish(store, key, 1, { rc: 1 }, +w.now); // a late answer of the lost run changes nothing
          assert.equal(store.read(key)?.status, 'queued');
          await w.walk('guardian-spot-watch', deps());
          assert.equal(store.read(key)?.attempt, 2);
          for (const other of jobs.slice(1)) assert.equal(store.read(other.key)?.status, 'running');
          ctx.recorder.event('stage.gone', { mode, job: back });
          continue;
        }
        if (mode === 'interrupt') {
          const { host, key } = first;
          const saved = receipt(key);
          w.notices[host] = JSON.stringify({ schema: 1, host, provider: 'aws', reason: 'spot-preempt',
            source: 'aws-instance-action', noticeAt: at, goneBy: new Date(+w.now + 120_000).toISOString(), writer: 'guardian.spot-watch' });
          await w.walk('guardian-spot-watch', deps());
          assert.equal(store.read(key)?.status, 'queued');
          await w.walk('guardian-spot-watch', deps());
          finish(store, key, 1, { rc: 1 }, +w.now);
          assert.equal(store.read(key)?.attempt, 2);
          assert.equal(store.read(key)?.params.avoid_hosts, host);
          assert.equal(JSON.parse(readFileSync(saved, 'utf8')).key, key);
          const events = readFileSync(join(store.root, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
          assert.deepEqual(events.filter(e => e.key === key).map(e => e.outcome), ['infra-retry']);
          writeFileSync(saved, 'replacement receipt');
          assert.equal(JSON.parse(readFileSync(events[0].receiptPath, 'utf8')).key, key);
          assert.equal(store.read(jobs[1]!.key)?.status, 'running');
          ctx.recorder.event('stage.interruption', { events });
          continue;
        }
        w.setPressure(false);
        localRoom = 8;
        // A new machine is still on its way: nobody is parked until it is ready.
        const before = w.fleet(), coming = { ...before.workers[0]!, host: 'spot-coming', state: 'joining' as const, stateAt: at, launchedAt: at };
        saveFleet(deps(), { ...before, workers: [...before.workers, coming] });
        w.cloud[coming.host] = { state: 'running' };
        await nodeFacts(deps()); nodeGuard(deps());
        assert.deepEqual(hosts.map(h => spotDrain(root, h)?.signal), [undefined, undefined, undefined]);
        saveFleet(deps(), { ...w.fleet(), workers: [{ ...coming, state: 'gone', endedAt: at }] });
        await scale();
        // Demand alone takes out no machine that has a check running. The end of its lease does, once that check is done.
        assert.deepEqual(hosts.map(h => spotDrain(root, h)?.signal), [undefined, undefined, undefined]);
        const leased = w.fleet();
        saveFleet(deps(), { ...leased, workers: leased.workers.map(row => hosts.includes(row.host) ? { ...row, supplyExpiresAt: at } : row) });
        await scale();
        assert.deepEqual(hosts.map(h => spotDrain(root, h)?.signal), ['park', 'park', 'park']);
        assert.equal(w.calls.some(c => c.startsWith('terminate:')), false);
        const { host, ...queued } = first;
        store.write({ ...queued, key: 'waiting', status: 'queued' });
        dispatchOnce(store, loadJobKinds(), { nowMs: +w.now, runnerHost: host, spotSignal: h => spotDrain(root, h)?.signal,
          room: () => hosts.map(host => ({ host, free: 1 })), alive: () => true, kill: () => assert.fail('killed'),
          launch: () => assert.fail('assigned to parked worker') });
        assert.equal(store.read('waiting')?.status, 'queued');
        for (const { key } of jobs) finish(store, key, 1, { rc: 0 }, +w.now, () => receipt(key));
        const missing = store.read(first.key)!.result!.receiptPath!;
        renameSync(missing, missing + '.pending');
        await scale();
        assert.equal(w.cloud[first.host]?.state, 'running');
        renameSync(missing + '.pending', missing);
        await scale();
        for (const { key, host } of jobs) {
          const job = store.read(key)!;
          assert.equal(job.status, 'done');
          assert.equal(JSON.parse(readFileSync(job.result!.receiptPath!, 'utf8')).key, key);
          assert.equal(w.cloud[host]?.state, 'terminated');
        }
        ctx.recorder.event('stage.park', { hosts, receipts: jobs.map(j => store.read(j.key)?.result) });
      } finally { w.restoreEnv(); }
    }
    return { ok: true };
  },
}];
