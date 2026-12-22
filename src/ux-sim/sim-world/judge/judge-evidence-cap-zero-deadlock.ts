import assert from 'node:assert/strict';
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { recordJudgeStage } from '../../../kit/judge-queue/stage-owner.js';
import { gatherReadings, loadStageCapacity } from '../../../kit/stage-capacity/live.js';
import { judgeEvidenceDemand } from '../../../kit/stage-slots/judge-evidence.js';
import { measureStageSlots } from '../../../kit/stage-slots/live.js';
import { desk } from '../supervisors/GOAL-JUDGE-EVIDENCE-CAP-ZERO-DEADLOCK-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-EVIDENCE-CAP-ZERO-DEADLOCK',
  title: 'Queued judge work keeps admission open when the butler queue is empty',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const { w, now, home, tick, store, fleet, dispatch } = desk(root);
      // U1: no tick rows, 50 facts jobs, ten test-run slots and no pregate bodies.
      assert.equal(judgeEvidenceDemand(root, now)?.queueDepth, 50);
      w.facts.clear();
      const report = await w.tick({
        merged: new Set([43000]), enqueueFacts() {},
        stageInputs() {
          const demand = judgeEvidenceDemand(root, now)!;
          return { evidenceBacklog: demand.queuedJobs, busyBodies: demand.busyJobs,
            availableBodies: 0, cacheHitRatio: null, costLastHour: null };
        },
      });
      const decision = report.stageDecision!;
      assert.deepEqual([decision.inputs.evidenceBacklog, decision.inputs.waitingCells, decision.bodyLimit], [50, 1, 0]);
      recordJudgeStage(home, decision);
      tick(now, report.notSigned);
      assert.equal(judgeEvidenceDemand(root, now)?.queueDepth, 50, 'The waiting PR already has a job');
      tick(now, [...report.notSigned, { cell: 'OTHER', why: 'Waiting for PR facts', waitsOn: [1] }]);
      const demand = judgeEvidenceDemand(root, now)!;
      assert.deepEqual([demand.queuedJobs, demand.waitingCells, demand.queueDepth], [50, 2, 51]);
      const slots = measureStageSlots({ now, stateRoot: root, review: null, landActiveTick: null }).snapshot.stages.judge;
      const pipeline = gatherReadings(root, now, loadStageCapacity(undefined, undefined, root),
        { idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null }).flow?.judge;
      assert.deepEqual([slots?.queueDepth, pipeline?.queue], [51, 51]);

      tick();
      assert.deepEqual([fleet().cap, fleet().bodies.length], [8, 0]);
      const launched = dispatch().launched;
      assert.ok(launched.length >= 8 && launched.length <= 10);
      assert.ok(launched.every(row => store.read(row.key)?.host === 'synthetic-test-run'));
      ctx.recorder.event('judge.admission', { launched: launched.length, depth: demand.queueDepth });

      // Leave one queued job so proportional sizing alone cannot meet the policy floor.
      const keep = store.list().find(job => job.status === 'queued')!;
      for (const job of store.list()) if (job.key !== keep.key) store.remove(job.key);
      unlinkSync(join(home, 'last-tick.json'));
      assert.deepEqual([fleet().cap, fleet().factsCap], [8, 8]);
      tick(now - 3_600_000);
      assert.deepEqual([fleet().cap, fleet().factsCap], [8, 8]);
      assert.equal(dispatch(true).launched.length, 0);
      const incidents = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line)).filter(row => row.ev === 'judge-cap-zero');
      assert.deepEqual(incidents.map(row => [row.owner, row.queued, row.cap]), [['REVIEW-LOOP', 1, 0]]);
      assert.equal(dispatch().launched.length, 1);
      store.remove(keep.key);
      tick();
      assert.deepEqual([fleet().cap, fleet().bodies.length], [0, 0]);
      ctx.recorder.event('judge.recovery', { incidents: incidents.length, idleCap: fleet().cap });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
