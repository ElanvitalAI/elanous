import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadCards } from '../../../judge-butler/cards.js';
import { collect, finish, sceneTransportPending, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runPrFactsJob } from '../../../kit/gate-desk/live.js';
import { prFactsJobParams } from '../../../kit/pr-facts/envelope.js';
import { measureStageSlots } from '../../../kit/stage-slots/live.js';
import { demandExtra, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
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
      // Keep the ten-body recovery checks above, then add enough healthy bodies to exercise the policy ceiling.
      const scaleHosts = [...hosts, ...Array.from({ length: 70 }, (_, i) => ({ host: 'body-' + (i + hosts.length), free: 1 }))];
      // A paid body must not cancel its own demand when it boots.
      writeFileSync(env.RESOURCE_FACTS_POLICY, JSON.stringify({
        hosts: Object.fromEntries(scaleHosts.map(({ host }) => [host, { paid: true, paidApproved: true }])),
      }));
      for (const { host } of scaleHosts) {
        assert.equal(writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'SimKit',
          addTags: ['role:hand', 'billing:spot', 'capability:userns'] }, { ledgerPath, now: new Date(now - 1) }).result, 'applied');
      }
      recordWorldEvents(scaleHosts.map(({ host }) => ({ event: 'world-actor' as const, at: new Date(now).toISOString(), by: 'GUARDIAN',
        actor: { id: 'host:' + host, kind: 'host' as const, mode: 'owner' as const, host,
          meta: { ncpu: 128, load1: 0, loadAt: new Date(now).toISOString(), memAvailGb: 128, diskFreeMb: 65536 } } })), ledgerPath);
      const checks = [...liveReadinessGate().contract!.checks.keys()];
      liveWriteRows(scaleHosts.map(({ host }) => ({ host, row: { at: new Date(now).toISOString(), verdict: 'ready' as const,
        failed: [], passed: checks, repoLagH: 0, kind: 'relay' as const } })), ledgerPath, new Date(now));
      resetResourceFactsCache();
      const kinds = loadJobKinds(), store = liveDeskStore(root);
      const dispatch = (count: number) => liveDispatch(root, now, {
        room: lane => lane === 'hand-placement' ? hosts.slice(0, count) : [],
        laneCap: () => 80,
        spotSignal: () => undefined, // No external spot drains in this universe.
        sceneTools: job => {
          assert.equal(job.params.world, 'worker');
          assert.equal(job.params.scene, 'RTU-CACHE-LRU');
          assert.equal(job.params.head, head);
          return [];
        },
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
      // The original ten-body checks remain above; scale-out is a separate admission pass over the same desk.
      for (const job of store.list()) store.remove(job.key);
      for (let i = 0; i < 80; i++) {
        submit(store, kinds, { by, kind: i % 2 ? 'sim-scene' : 'e4-evidence', params: i % 2
          ? scene('SCALE-' + i) : { cell: 'SCALE-' + i, version, build: head } }, now - (299 * 60_000));
      }
      const admission = await setOpsValue({ key: 'job-kinds.yaml#desk.admission.lane_cap', value: '80', by: 'GUARDIAN', why: 'judge fleet capacity scene' }, { stateRoot: root, now: new Date(now) });
      assert.equal(admission.ok, true, JSON.stringify(admission));
      resetOpsValuesMemo();
      const scaled = liveDispatch(root, now, {
        room: lane => lane === 'hand-placement' ? scaleHosts : [],
        laneCap: () => 80,
        spotSignal: () => undefined,
        sceneTools: job => { assert.equal(job.params.world, 'worker'); assert.equal(job.params.scene, 'RTU-CACHE-LRU'); assert.equal(job.params.head, head); return []; },
        launch: () => process.pid,
      });
      const fleetBodies = scaleHosts.length;
      assert.equal(fleetBodies, 80, `expected 80 healthy fleet bodies, observed ${fleetBodies}`);
      assert.equal(scaled.running, 80, `expected concurrency to reach policy cap 80, observed ${scaled.running}`);
      const home = join(root, 'loop-agents/judge-butler');
      mkdirSync(home, { recursive: true });
      const runnerMemory = fileMemory(join(root, 'runner-memory'));
      const runnerState = runnerMemory.readState();
      runnerMemory.writeState({ ...runnerState, judgeQueue: { since: Object.fromEntries(queue.map(row => [row.cell, row.since])), wake: {} } });
      const demandCells = queue.map(row => ({ id: row.cell, title: row.cell, status: 'yellow' as const, evidence: '#43001 merged', owner: 'TC', doneCriterion: 'focused tests pass on the landed head' }));
      const demandFacts = new Map([[43001, { ...facts.get(43001)!, binding: { ...facts.get(43001)!.binding, declared: demandCells.map(cell => cell.id) } }]]);
      let view = { now: new Date(now), version, cells: demandCells, prFacts: demandFacts, holds: [], blocks: [], hands: [], signDeadlineMs: null };
      const runnerIo: JudgeButlerTickIo = {
        nowMs: () => now, processStartMs: () => now, early: () => ({}), compiled: () => null,
        lock: () => ({ held: false, release() {} }) as never, cards: () => loadCards(), voiceLlm: () => null,
        phaseBegin: () => null, recovery: () => null, smart: async () => null, inboxPass: (() => null) as never,
        beat: () => {}, liveWaitCells: async () => null, journalRollup: async () => null, l0: () => 'OP',
        liveContext: () => ({ view, ports: { memory: runnerMemory, merged: new Set(), readCell: (id: string) => demandCells.find(cell => cell.id === id) ?? null,
          freshFacts: () => new Map(), decomposeCriterion: async () => ({ trusted: true, requirements: [] }),
          judgeCriterion: async () => ({ trusted: true, policyVersion: 'sim', requirements: [] }),
          expireHolds: () => [], answerHand: () => null, escalateHand: () => null, post: () => null,
          desk: ports.desk }, inbox: null, store: null, stateRoot: root, close() {} }) as never,
      };
      const producedTick = await judgeButlerTickWith(runnerIo)({ stateRoot: root });
      const produced = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as { queue?: unknown[] };
      assert.ok(Array.isArray(produced.queue), 'runTick must produce last-tick.json before demand is measured');
      const forecast = (rows: typeof queue) => {
        view = { ...view, cells: rows.map(row => ({ id: row.cell, title: row.cell, status: 'yellow' as const, evidence: rows.length ? '#43001 merged' : '', owner: 'TC', doneCriterion: 'focused tests pass on the landed head' })) };
        runnerMemory.writeState({ ...runnerMemory.readState(), judgeQueue: { since: Object.fromEntries(rows.map(row => [row.cell, row.since])), wake: {} } });
        const judge = measureStageSlots({ now, stateRoot: root, review: null, landActiveTick: null }).snapshot.stages.judge!;
        const extra = demandExtra({ stages: { judge } }, loadSpotPolicy())?.extra;
        assert.equal(judge.queueDepth, rows.length, `expected runTick queue depth ${rows.length}, observed ${judge.queueDepth}`);
        ctx.recorder.event('judge.forecast', { judge, extra });
        return [judge.localRoom, judge.queueDepth, judge.oldestAgeMin, judge.cap, extra];
      };
      assert.deepEqual(forecast(queue), [0, 300, 299, 80, 80]);
      for (const job of store.list()) store.remove(job.key);
      view = { ...view, cells: [] };
      await judgeButlerTickWith(runnerIo)({ stateRoot: root });
      assert.deepEqual(forecast([]), [0, 0, null, 0, 0]);
      assert.equal(scaled.running, 80, `expected concurrency to reach policy cap 80, observed ${scaled.running}`);
      assert.equal(producedTick.acted, false);
      ctx.recorder.event('judge.concurrency', { running: full.running, policyCap: 80 });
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
