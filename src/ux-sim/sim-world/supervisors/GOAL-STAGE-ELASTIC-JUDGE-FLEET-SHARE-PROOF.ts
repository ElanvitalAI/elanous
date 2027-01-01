// Synthetic transport only; production demand, dispatch, receipts, table and signing fences.
// Process lifecycle (setsid/double-fork/sync-busy/reaper/Windows/inherited-fd): N/A.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { submit, finish } from '../../../kit/gate-desk/index.js';
import { judgeFleet } from '../../../kit/gate-desk/judge-fleet.js';
import { judgeEvidenceDemand } from '../../../kit/stage-slots/judge-evidence.js';
import { measureStageSlots, writeStageSlotsSnapshot, stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import { foldStageTable } from '../../../kit/stage-capacity/index.js';
import { gatherReadings, loadStageCapacity } from '../../../kit/stage-capacity/live.js';
import { fleetShare, shareBounds, stageOrder } from '../../../kit/fleet-conductor/stage-share.js';
import { kindOf } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { decisionShards } from '../../../kit/judge-queue/shards.js';
import type { Action } from '../../../judge-butler/body.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { demandExtra, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-STAGE-ELASTIC-JUDGE-FLEET-SHARE-PROOF',
  title: 'evidence cells lease fleet bodies within desk admission limits and release after draining',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.now(), head = 'a'.repeat(40);
    const env = { RESOURCE_FACTS_POLICY: join(root, 'hosts.json'), RESOURCE_FACTS_LEDGER: resourceLedgerPath(root),
      ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' };
    const before = Object.keys(env).map(k => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      // Deliberately put the local host last lexically and in the room input.
      const hosts = Array.from({ length: 20 }, (_, i) => ({ host: i === 19 ? 'z-owned' : 'a-spot-' + i, free: 4 }));
      writeFileSync(env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: Object.fromEntries(hosts.map(({ host }) =>
        [host, { paid: host !== 'z-owned', paidApproved: true, preemptible: host !== 'z-owned' }])) }));
      for (const { host } of hosts) assert.equal(writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'SimKit',
        addTags: ['role:hand', 'capability:userns', host === 'z-owned' ? 'billing:owned' : 'billing:spot'] },
      { ledgerPath: env.RESOURCE_FACTS_LEDGER, now: new Date(now - 1) }).result, 'applied');
      recordWorldEvents(hosts.map(({ host }) => ({ event: 'world-actor' as const, at: new Date(now).toISOString(), by: 'GUARDIAN',
        actor: { id: 'host:' + host, kind: 'host' as const, mode: 'owner' as const, host,
          meta: { ncpu: 32, load1: 0, loadAt: new Date(now).toISOString(), factsAt: new Date(now).toISOString(), memAvailGb: 128, diskFreeMb: 65536 } } })), env.RESOURCE_FACTS_LEDGER);
      const checks = [...liveReadinessGate().contract!.checks.keys()];
      liveWriteRows(hosts.map(({ host }) => ({ host, row: { at: new Date(now).toISOString(), verdict: 'ready' as const,
        failed: [], passed: checks, repoLagH: 0, kind: 'relay' as const } })), env.RESOURCE_FACTS_LEDGER, new Date(now));
      resetResourceFactsCache();
      const home = join(root, 'loop-agents/judge-butler');
      mkdirSync(home, { recursive: true });
      const queue = Array.from({ length: 80 }, (_, i) => ({ cell: 'CELL-' + i, lane: i % 2 ? 'evidence' : 'butler', since: new Date(now - 20 * 60000).toISOString() }));
      const put = (rows: typeof queue, at = now) => writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: new Date(at).toISOString(), queue: rows }));
      put(queue.map(r => ({ ...r, since: new Date(now).toISOString() })));
      assert.equal(judgeEvidenceDemand(root, now)?.cap, 20);
      put([...queue, queue[0]!, { cell: 'SIGN-ONLY', lane: 'jud', since: new Date(now).toISOString() }]);
      assert.equal(judgeEvidenceDemand(root, now)?.queueDepth, 80);
      const snapshot = measureStageSlots({ now, stateRoot: root, review: null, landActiveTick: null }).snapshot;
      assert.equal(snapshot.stages.judge?.cap, 80);
      assert.equal(snapshot.stages.judge?.waitP50Min, 20);
      assert.ok(writeStageSlotsSnapshot(snapshot, stageSlotsSnapshotPath(root)));
      const policy = loadStageCapacity(undefined, undefined, root);
      const share = () => fleetShare(foldStageTable(gatherReadings(root, now, policy, {
        idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null,
      }), 50, policy, now), shareBounds(root));
      assert.ok(Math.abs(share()['judge-evidence'] - 0.4) < 1e-9); // the rest is the floor of new work (FLEET-SHARE-BOUNDS)
      const conductor = loadFleetConductorPolicy(undefined, root);
      assert.equal(kindOf('SCENE-AUTHOR-' + 'A'.repeat(24), conductor), 'sim-scene');
      assert.equal(stageOrder(['implement', 'implement', 'sim-scene'], share(), k => k, () => 'P0')[1], 'sim-scene');
      const store = liveDeskStore(root), kinds = loadJobKinds();
      for (const [i, row] of queue.entries()) {
        const request: Parameters<typeof submit>[2] = { by: 'JUDGE-BUTLER', ...(i % 2
          ? { kind: 'sim-scene', params: { cell: row.cell, world: 'worker', scene: 'RTU-CACHE-LRU', pr: '43001', head, required_tools: '' } }
          : { kind: 'e4-evidence', params: { cell: row.cell, version: 'test', build: head } }) };
        submit(store, kinds, request, now);
        assert.ok(submit(store, kinds, request, now).reused);
      }
      const room = (lane: string) => lane === 'hand-placement' ? hosts : [];
      const registry = new Set(hosts.map(h => h.host));
      const fleet = judgeFleet(root, now, room, registry);
      assert.equal(fleet.cap, 80);
      assert.equal(fleet.bodies[0]?.host, 'z-owned');
      const launched: string[] = [];
      const dispatch = () => liveDispatch(root, now, { room, spotSignal: () => undefined, sceneTools: job => {
        assert.equal(job.params.world, 'worker');
        assert.equal(job.params.scene, 'RTU-CACHE-LRU');
        assert.equal(job.params.head, head);
        return [];
      }, launch: job => { launched.push(job.host!); return process.pid; } });
      const first = dispatch();
      // #49845: the desk bounds concurrency even when the fleet has more bodies.
      const admissionCap = Math.min(queue.length, fleet.cap, kinds.desk.admission?.laneCap ?? fleet.cap);
      assert.equal(first.launched.length, admissionCap, JSON.stringify(first));
      assert.equal(first.running, admissionCap);
      assert.deepEqual(launched.slice(0, hosts[0]!.free), Array(hosts[0]!.free).fill('z-owned'));
      for (const { host, free } of hosts) assert.ok(launched.filter(h => h === host).length <= free);
      assert.equal(dispatch().launched.length, 0);
      const completed = new Set<string>();
      let batch = first;
      while (completed.size < queue.length) {
        assert.ok(batch.launched.length > 0, JSON.stringify(batch));
        assert.ok(batch.running <= admissionCap);
        const running = store.list().filter(j => j.status === 'running');
        assert.equal(running.length, batch.launched.length);
        for (const j of running) {
          assert.ok(!completed.has(j.key), 'a completed job must never be launched twice');
          assert.equal(finish(store, j.key, j.attempt + 1, { rc: 0 }, now)?.status, 'running');
          const done = finish(store, j.key, j.attempt, { rc: 0 }, now)!;
          assert.equal(done.status, 'done');
          // The fake launcher owns no process group: release its liveness sentinel on completion.
          store.write({ ...done, runner: undefined });
          completed.add(j.key);
        }
        if (completed.size < queue.length) batch = dispatch();
      }
      assert.equal(completed.size, queue.length);
      assert.equal(store.list().filter(j => j.status === 'done').length, queue.length);
      // Overlapping, differently sized sign passes contend on the existing cell fence.
      const actions: Action[] = queue.map(r => ({ kind: 'sign', cell: r.cell, why: 'receipt', evidence: [],
        expected: { title: r.cell, status: 'yellow', evidence: '' }, doneBy: null }));
      const a = decisionShards(root, 'test', 80, () => now), b = decisionShards(root, 'test', 1, () => now);
      const signed: string[] = [], releases: Array<() => void> = [];
      await Promise.all([a, b].map(shards => shards.dispatch([...actions, ...actions], async (batch, index) => {
        for (const action of batch) {
          if (action.kind !== 'sign') continue;
          const grant = shards.claim(action.cell, index);
          if (!grant) continue;
          assert.ok(grant.fence());
          signed.push(action.cell);
          releases.push(grant.release);
          await Promise.resolve();
        }
      })));
      releases.forEach(release => release());
      assert.equal(signed.length, 80);
      assert.equal(new Set(signed).size, 80);
      put([]);
      assert.equal(judgeFleet(root, now, room, registry).bodies.length, 0);
      assert.equal(share()['judge-evidence'], 0);
      const empty = measureStageSlots({ now, stateRoot: root, review: null, landActiveTick: null }).snapshot.stages.judge!;
      assert.equal(empty.cap, 0);
      assert.equal(demandExtra({ stages: { judge: empty } }, loadSpotPolicy())?.extra, 0);
      assert.equal(dispatch().running, 0);
      put(queue, now - 60 * 60000);
      assert.equal(judgeEvidenceDemand(root, now), undefined);
      ctx.recorder.event('judge.stage-elastic', { waiting: 80, bodies: 20, concurrent: first.running, signed: signed.length, doubleSigns: 0, releasedCap: empty.cap });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const [k, v] of before) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  },
}];
