import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { collect, finish, sceneTransportPending, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runPrFactsJob } from '../../../kit/gate-desk/live.js';
import { prFactsJobParams } from '../../../kit/pr-facts/envelope.js';
import { measureStageSlots } from '../../../kit/stage-slots/live.js';
import { demandExtra, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-VIA-FLEET-BODY',
  title: 'Judge evidence scales across fleet bodies while the butler alone signs',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.now(), ledgerPath = resourceLedgerPath(root);
    const env = { RESOURCE_FACTS_POLICY: join(root, 'spots.json'), RESOURCE_FACTS_LEDGER: ledgerPath, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' };
    const previous = Object.keys(env).map(k => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      const by = 'JUDGE-BUTLER', head = 'a'.repeat(40), version = 'test';
      const hosts = Array.from({ length: 10 }, (_, i) => ({ host: 'body-' + i, free: 1 }));
      // A paid body must not cancel its own demand when it boots.
      writeFileSync(env.RESOURCE_FACTS_POLICY, JSON.stringify({
        hosts: Object.fromEntries(hosts.map(({ host }) => [host, { paid: true, paidApproved: true }])),
      }));
      for (const { host } of hosts) {
        assert.equal(writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'SimKit',
          addTags: ['role:hand', 'billing:spot', 'capability:userns'] }, { ledgerPath, now: new Date(now - 1) }).result, 'applied');
      }
      recordWorldEvents(hosts.map(({ host }) => ({ event: 'world-actor' as const, at: new Date(now).toISOString(), by: 'GUARDIAN',
        actor: { id: 'host:' + host, kind: 'host' as const, mode: 'owner' as const, host,
          meta: { ncpu: 32, load1: 0, loadAt: new Date(now).toISOString(), memAvailGb: 128, diskFreeMb: 65536 } } })), ledgerPath);
      liveWriteRows(hosts.map(({ host }) => ({ host, row: { at: new Date(now).toISOString(), verdict: 'ready' as const,
        failed: [], passed: [...liveReadinessGate().contract!.checks.keys()], repoLagH: 0, kind: 'relay' as const } })), ledgerPath, new Date(now));
      resetResourceFactsCache();
      const kinds = loadJobKinds(), store = liveDeskStore(root);
      const dispatch = (count: number) => liveDispatch(root, now, {
        room: lane => lane === 'hand-placement' ? hosts.slice(0, count) : [],
        launch: () => process.pid,
      });
      const scene = (cell: string) => ({ cell, world: 'worker', scene: 'RTU-CACHE-LRU', pr: '43001', head });
      const { key } = submit(store, kinds, { by, kind: 'sim-scene', params: scene('CELL') }, now).job;
      assert.equal(dispatch(2).launched[0]?.host, 'body-0');
      const lost = () => finish(store, key, store.read(key)!.attempt, { failed: true, rc: null, why: 'infra ssh closed' }, now);
      lost();
      const retry = dispatch(2);
      assert.equal(retry.infraRequeued?.length, 1);
      assert.equal(retry.launched[0]?.host, 'body-1');
      assert.equal(finish(store, key, 1, { rc: 0 }, now)?.status, 'running');
      lost();
      assert.equal(dispatch(2).infraRequeued, undefined);

      const memory = fileMemory(join(root, 'memory')), writes: string[] = [], cards: string[] = [];
      const cell = { doneCriterion: 'focused tests pass on the landed head', id: 'CELL', title: 'CELL', status: 'yellow', evidence: '#43001 merged', owner: 'TC' };
      const facts = new Map<number, import('../../../judge-butler/done-when.js').PrFacts>([[43001, { pr: 43001, landedHead: head, merged: true, files: ['src/a.ts', 'src/a.test.ts'],
        securityFindings: [], binding: { declared: ['CELL'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: 'PREGATE-GREEN/43001-aaaaaaaaaaaa-simhost', focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } }]]);
      let available = 2;
      const ports: ButlerPorts = {
        memory, merged: new Set([43001]), readCell: () => cell, freshFacts: () => facts,
        decomposeCriterion: async (_, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
        judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: [{ id: 'R1', classification: 'must', fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'focused receipt' }] }),
        expireHolds: () => [], answerHand: () => null, escalateHand: () => null,
        sign: (id, evidence, _expected, actor, commit) => commit(() => {
          writes.push(actor.decidedBy + '/' + id);
          Object.assign(cell, { status: 'green', evidence, updatedBy: actor.decidedBy });
        }),
        post: (k, to) => k.startsWith('sim-infra-card:') ? cards.push(to) : null,
        desk: {
          sceneBodies: () => hosts.slice(0, available).map(h => h.host),
          collect: () => collect(store, by),
          transportScenes: () => store.list().filter(j => sceneTransportPending(j, kinds)),
          submit: (kind, params) => {
            const result = submit(store, kinds, { by, kind, params }, now);
            return { ...result.job, reused: result.reused, requeued: result.requeued };
          },
        },
      };
      const tick = () => runTick({ now: new Date(now), version, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      assert.deepEqual((await tick()).signRefused, []);
      assert.equal(memory.readState().sent['sim-infra:CELL:aaaaaaaaaaaa'], undefined);
      await tick();
      assert.equal(store.read(key)?.status, 'failed');
      available = 3;
      await tick();
      assert.deepEqual(cards, ['GUARDIAN']);
      assert.deepEqual(writes, []);
      assert.equal(store.read(key)?.status, 'queued');
      assert.equal(dispatch(3).launched[0]?.host, 'body-2');
      finish(store, key, 3, { rc: 0 }, now);
      const signed = await tick();
      assert.deepEqual(signed.signed, ['CELL'], JSON.stringify(signed.notSigned));
      assert.deepEqual(writes, ['JUDGE-BUTLER/CELL']);
      ctx.recorder.event('judge.recovery', { writes, cards, retries: retry.infraRequeued });

      const params = prFactsJobParams({ pr: 2, head, old: null, main: head, build: head, policyHash: 'b'.repeat(64) });
      submit(store, kinds, { by, kind: 'pr-facts', params }, now);
      const draft = store.read(dispatch(10).launched[0]!.key)!;
      assert.equal(draft.kind, 'pr-facts');
      assert.equal(draft.judgeBody, true);
      const outcome = runPrFactsJob(draft, (commit, argv) => {
        assert.equal(commit, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
        assert.deepEqual(argv.slice(0, 2), ['bun', 'src/kit/pr-facts/worker.ts']);
        return { kind: 'infra', reason: 'preempted' };
      });
      assert.deepEqual(outcome, { failed: true, rc: null, why: 'infra preempted' });
      if (!('rc' in outcome)) throw new Error('Expected a transport failure');
      finish(store, draft.key, draft.attempt, outcome, now);
      const replacement = dispatch(10).launched[0]!;
      assert.notEqual(replacement.host, draft.host);
      finish(store, draft.key, 2, { rc: 0 }, now);

      const queue = Array.from({ length: 300 }, (_, i) => ({ cell: 'ITEM-' + i, lane: 'evidence', since: new Date(now - i * 60_000).toISOString() }));
      for (const [i, row] of queue.entries()) {
        const job = i % 2 ? { kind: 'sim-scene', params: scene(row.cell) }
          : { kind: 'e4-evidence', params: { cell: row.cell, version, build: head } };
        submit(store, kinds, { by, ...job }, now);
      }
      assert.equal(dispatch(3).running, 3);
      const full = dispatch(10);
      assert.equal(full.running, hosts.length);
      assert.equal(dispatch(10).launched.length, 0);
      const active = store.list().filter(j => j.status === 'running');
      assert.deepEqual([...new Set(active.map(j => j.kind))].sort(), ['e4-evidence', 'sim-scene']);
      assert.equal(new Set(active.map(j => j.host)).size, hosts.length);
      assert.ok(active.every(j => j.judgeBody && j.host?.startsWith('body-')));
      const home = join(root, 'loop-agents/judge-butler');
      mkdirSync(home, { recursive: true });
      const forecast = (rows: typeof queue) => {
        writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: new Date(now).toISOString(), queue: rows }));
        const judge = measureStageSlots({ now, stateRoot: root, review: null, landActiveTick: null }).snapshot.stages.judge!;
        const extra = demandExtra({ stages: { judge } }, loadSpotPolicy())?.extra;
        ctx.recorder.event('judge.forecast', { judge, extra });
        return [judge.localRoom, judge.queueDepth, judge.oldestAgeMin, judge.cap, extra];
      };
      assert.deepEqual(forecast(queue), [0, 300, 299, 80, 80]);
      for (const job of store.list()) store.remove(job.key);
      assert.deepEqual(forecast([]), [0, 0, null, 0, 0]);
      ctx.recorder.event('judge.concurrency', { running: full.running });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error).replace(/\s+/g, ' '));
    } finally {
      for (const [k, value] of previous) {
        if (value === undefined) delete process.env[k]; else process.env[k] = value;
      }
    }
  },
}];
