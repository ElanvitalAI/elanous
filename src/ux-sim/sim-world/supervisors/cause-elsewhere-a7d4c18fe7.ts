import assert from 'node:assert/strict';
import { decideJudgeStage } from '../../../kit/judge-queue/stage-owner.js';
import { shardPolicy } from '../../../kit/judge-queue/shards.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-A7D4C18FE7',
  title: 'Judge stage body policy matches required capacity',
  async run(ctx) {
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const get = (key: string) => opsNumber('judge-butler-shards.yaml#' + key);
      // source: #65710
      assert.equal(get('body_max'), 80, 'body_max');
      // source: #65710
      assert.equal(get('work_per_body'), 3, 'work_per_body');
      // Unrelated policy defaults remain pinned to the original file.
      assert.deepEqual(['cells_per_shard', 'k_max', 'review_wait_target_min', 'judge_wait_target_min',
        'fixed_conversion_max', 'stage_max_age_min', 'event_watch_ms'].map(get), [20, 8, 10, 10, 4, 30, 1000]);
      assert.deepEqual(shardPolicy(), { perShard: 20, kMax: 8, ttlMin: 10 });
      const decide = (waitingCells: number) => decideJudgeStage({ waitingCells, evidenceBacklog: 0, cacheHitRatio: 1,
        availableBodies: 100, busyBodies: 0, costLastHour: null }, '2026-12-23T00:00:00.000Z');
      // source: #65710
      assert.equal(decide(52).bodyLimit, 18, '52 waiting cells use three work items per body');
      // source: #65710
      assert.equal(decide(300).bodyLimit, 80, 'body cap');
      assert.equal(decide(0).bodyLimit, 0, 'empty queue');
      ctx.recorder.event('judge-stage.policy', { bodyLimit: decide(52).bodyLimit, cap: decide(300).bodyLimit });
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}, {
  id: 'GOAL-LAND-REPAIR-65812-PROOF',
  title: 'Fresh judge capacity retains the existing shard policy',
  async run(ctx) {
    const previous = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const decide = (waitingCells: number, availableBodies: number) => decideJudgeStage({
        waitingCells, evidenceBacklog: 0, cacheHitRatio: 1, availableBodies, busyBodies: 0, costLastHour: null,
      }, '2026-12-23T00:00:00.000Z');
      // source: #65812
      assert.deepEqual([decide(0, 100).bodyLimit, decide(52, 100).bodyLimit, decide(300, 100).bodyLimit, decide(52, 4).bodyLimit], [0, 18, 80, 4]);
      // source: #65812
      assert.deepEqual([decide(52, 100).k, decide(300, 100).k], [3, 8]);
      ctx.recorder.event('judge-stage.baseline', { bodyLimit: decide(52, 100).bodyLimit, shards: decide(300, 100).k });
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}];
