// L2: synthetic arrivals at the real desk and butler entries; no remote processes.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, finish, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { judgeFleet } from '../../../kit/gate-desk/judge-fleet.js';
import { judgeEvidenceDemand } from '../../../kit/stage-slots/judge-evidence.js';
import { decideJudgeStage, recordJudgeStage } from '../../../kit/judge-queue/stage-owner.js';
import { measureStageSlots } from '../../../kit/stage-slots/live.js';
import { gatherReadings, loadStageCapacity } from '../../../kit/stage-capacity/live.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { world } from './GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-JUDGE-EVIDENCE-CAP-ZERO-DEADLOCK-PROOF';
export function desk(root: string) {
  const w = world(root, 1, 0), now = w.now(), store = liveDeskStore(root), kinds = loadJobKinds();
  const home = join(root, 'loop-agents/judge-butler');
  mkdirSync(home, { recursive: true });
  const tick = (at = now, notSigned: unknown[] = []) => writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: new Date(at).toISOString(), queue: [], notSigned }));
  tick();
  // 출처: board reproduction U1: 50 queued facts, test-run room 10.
  const hosts = [{ host: 'synthetic-test-run', free: 10 }];
  const room = (lane: string) => lane === 'test-run' ? hosts : [];
  const registry = new Set(hosts.map(h => h.host));
  for (let i = 0; i < 50; i++) submit(store, kinds, { kind: 'pr-facts', by: 'JUDGE-BUTLER', params: {
    pr: String(43000 + i), head: 'a'.repeat(40), old: 'false', policy: 'sim',
  } }, now - 50 + i);
  const start = opsNumber('stage-slots.yaml#judge_evidence.start', root);
  const fleet = () => judgeFleet(root, now, room, registry);
  const pass = (forced = false, loadPerCore = 0) => dispatchOnce(store, kinds, { nowMs: now, room, runnerHost: 'synthetic-hq',
    registryHosts: () => registry, judgeFleet: forced ? () => ({ cap: 0, bodies: [] }) : fleet, loadPerCore: () => loadPerCore,
    alive: () => true, kill() {}, launch: () => process.pid });
  // One pass admits at most desk.admission.new_per_tick (DESK-LANE-CAP-LAND-FINISHER) — the judge start is reached over passes.
  const dispatch = (forced = false, loadPerCore = 0) => {
    const first = pass(forced, loadPerCore), launched = [...first.launched];
    for (let r = first; r.launched.length && launched.length < start;) {
      assert.ok(r.launched.length <= kinds.desk.admission!.newPerTick);
      launched.push(...(r = pass(forced, loadPerCore)).launched);
    }
    return { ...first, launched };
  };
  return { w, now, store, kinds, home, tick, start, fleet, dispatch, room, registry };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id, title: 'Empty tick queue admits facts and the butler signs after facts land', async run(ctx) {
    try {
      const d = desk(ctx.universeRoot), { w, store, now } = d;
      const facts = new Map(w.facts); w.facts.clear();
      const wait = await w.tick({ merged: new Set(facts.keys()), enqueueFacts: () => {} });
      assert.equal(wait.signed.length, 0);
      assert.equal(wait.factsMissDeferred, 1);
      assert.equal(wait.stageDecision?.inputs.waitingCells, 1);
      d.tick(now, wait.notSigned);
      const demand = judgeEvidenceDemand(ctx.universeRoot, now)!;
      const report = d.dispatch();
      assert.ok(report.launched.length >= d.start, JSON.stringify({ launched: report.launched.length, waiting: report.waiting?.slice(0, 1) }));
      assert.equal(demand.queuedJobs, 50); assert.equal(demand.waitingCells, 1);
      // The butler's own waiting row names its PR, whose facts job is one of the 50: one need, not 51 bodies' worth.
      assert.equal(demand.queueDepth, 50);
      // A cell waiting on a PR nobody queued is still its own unit.
      d.tick(now, wait.notSigned.map(r => ({ ...r, waitsOn: [1] })));
      assert.equal(judgeEvidenceDemand(ctx.universeRoot, now)!.queueDepth, judgeEvidenceDemand(ctx.universeRoot, now)!.queuedJobs + 1);
      d.tick(now, wait.notSigned);
      const snapshot = measureStageSlots({ now, stateRoot: ctx.universeRoot, review: null, landActiveTick: null }).snapshot;
      const remaining = judgeEvidenceDemand(ctx.universeRoot, now)!;
      assert.equal(snapshot.stages.judge?.queueDepth, remaining.queueDepth);
      assert.ok(snapshot.line.includes(`→ ${remaining.cap} · queue age p50`), snapshot.line);
      const p = loadStageCapacity(undefined, undefined, ctx.universeRoot);
      const readings = gatherReadings(ctx.universeRoot, now, p, { idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null });
      assert.equal(readings.flow?.judge?.queue, judgeEvidenceDemand(ctx.universeRoot, now)!.queueDepth);
      for (const row of report.launched) {
        const job = store.read(row.key)!;
        finish(store, job.key, job.attempt, { rc: 0 }, now);
        const fact = facts.get(Number(job.params.pr));
        if (fact) w.facts.set(fact.pr, fact);
      }
      assert.ok(w.facts.size, 'Dispatched facts must include the waiting cell');
      w.advance(60_000);
      const signed = await w.tick();
      assert.equal(signed.signed.length, 1); assert.equal(w.writes.length, 1);
      ctx.recorder.event('judge.facts-unblocked', { launched: report.launched.length, signed: signed.signed.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  } },
  { id: id + '-STALE', title: 'Missing and stale tick snapshots retain admission; drained queue releases bodies', async run(ctx) {
    try {
      for (const mode of ['missing', 'stale']) {
        const root = join(ctx.universeRoot, mode), d = desk(root);
        if (mode === 'missing') rmSync(join(d.home, 'last-tick.json'));
        else d.tick(d.now - (opsNumber('stage-slots.yaml#judge_evidence.signal_max_age_min', root) + 1) * 60_000);
        assert.equal(judgeEvidenceDemand(root, d.now)?.queuedJobs, 50);
        assert.ok(d.fleet().cap >= d.start);
        assert.ok(d.dispatch().launched.length >= d.start);
        for (const job of d.store.list()) d.store.remove(job.key);
        d.tick();
        recordJudgeStage(d.home, decideJudgeStage({ waitingCells: 50, evidenceBacklog: 50, availableBodies: 10,
          busyBodies: 0, cacheHitRatio: null, costLastHour: null }, new Date(d.now).toISOString()));
        assert.equal(d.fleet().cap, 0); assert.equal(d.fleet().bodies.length, 0);
        assert.equal(d.dispatch().launched.length, 0);
      }
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  } },
  { id: id + '-SATURATED', title: 'Zero body allocation and busy evidence cannot starve test-run facts; forced zero is visible', async run(ctx) {
    try {
      const root = ctx.universeRoot, d = desk(root);
      recordJudgeStage(d.home, decideJudgeStage({ waitingCells: 1, evidenceBacklog: 50, availableBodies: 0,
        busyBodies: 0, cacheHitRatio: null, costLastHour: null }, new Date(d.now).toISOString()));
      // One job needs the YAML floor: proportional demand alone would admit one, below start.
      const jobs = d.store.list(); for (const job of jobs.slice(1)) d.store.remove(job.key);
      assert.ok(d.fleet().cap >= d.start);
      assert.ok(judgeFleet(root, d.now, d.room, d.registry, true).cap >= d.start);
      assert.equal(d.fleet().bodies.length, 0);
      const forced = d.dispatch(true);
      assert.equal(forced.launched.length, 0); assert.equal(forced.waiting?.[0]?.why, 'judge cap');
      const incident = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s)).find(r => r.ev === 'judge-cap-zero');
      assert.equal(incident.owner, 'REVIEW-LOOP'); assert.equal(incident.queued, 1);
      // Synthetic evidence occupies all body-budget slots on another lane.
      for (let i = 0; i < d.start; i++) {
        const { job } = submit(d.store, d.kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: 'BUSY-' + i, build: 'sim' } }, d.now);
        d.store.write({ ...job, status: 'running', host: 'synthetic-busy-body', startedAt: new Date(d.now).toISOString() });
      }
      assert.equal(d.dispatch().launched.length, 1);
      // Other judge kinds and facts-waiting cells are also visible in the common reader.
      submit(d.store, d.kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { cell: 'SCENE', world: 'test', scene: 'test', pr: '1', head: 'a'.repeat(40) } }, d.now);
      d.tick(d.now, [{ cell: 'WAIT', why: 'Waiting for PR facts' }, { cell: 'WAIT', why: 'Waiting for PR facts' }]);
      const demand = judgeEvidenceDemand(root, d.now)!;
      assert.equal(demand.queuedJobs, 1); assert.equal(demand.waitingCells, 1);
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  } },
];
