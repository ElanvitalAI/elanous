import { deepEqual, equal, rejects } from 'node:assert/strict';
import { join } from 'node:path';
import { reclaimLossScenario } from '../ops/GATE-JOB-RECLAIM-LOSS-LEDGER.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REMEASURE-SCENE-LOOKS-GATE-JOB-RECLAIM-LOSS-LEDGER-PROOF',
  title: 'The real reclaim scene records the lost attempt at the notice time',
  async run(ctx) {
    const events = new Map<string, any>();
    const recorder = { ...ctx.recorder, event(kind: string, data?: Readonly<Record<string, unknown>>) {
      events.set(kind, data);
      ctx.recorder.event(kind, data);
    } };
    const result = await reclaimLossScenario().run({ ...ctx, recorder });
    equal(result.ok, true, JSON.stringify(result));
    const door = events.get('desk.loss-command');
    deepEqual(door?.summary, { day: '2026-06-12', lost: 1, byKind: { 'pregate-light': 1 }, byHost: { 'spot-c': 1 } });
    equal(door?.loss?.length, 1);
    deepEqual([door?.loss?.[0]?.reason, door?.loss?.[0]?.host, door?.loss?.[0]?.kind, door?.loss?.[0]?.attempt, door?.loss?.[0]?.at],
      ['spot-reclaimed', 'spot-c', 'pregate-light', 1, '2026-06-12T01:02:03.000Z']);
    deepEqual([door?.failure?.why, door?.failure?.host, door?.failure?.attempt, door?.requeue?.attempt],
      ['infra push-failed', 'worker-d', 1, 2]);
    deepEqual([door?.retried?.status, door?.retried?.attempt, door?.retried?.host], ['running', 2, 'worker-d']);
    const reclaimed = events.get('desk.reclaimed');
    deepEqual([reclaimed?.queued?.status, reclaimed?.queued?.attempt, reclaimed?.event?.reason, reclaimed?.event?.at, reclaimed?.partial?.reason, reclaimed?.runningOnSpot?.length],
      ['queued', 2, 'spot-reclaimed', '2026-06-12T01:02:03.000Z', 'spot-reclaimed', 0]);
    equal(reclaimed?.queued?.params?.avoid_hosts?.split(',').includes('spot-a'), true);
    const retry = events.get('desk.retry');
    deepEqual([retry?.running?.status, retry?.running?.attempt, retry?.running?.host], ['running', 2, 'worker-b']);
    await rejects(() => reclaimLossScenario(async () => { throw new Error('synthetic command failure'); })
      .run({ ...ctx, universeRoot: join(ctx.universeRoot, 'failed-command'), recorder }), /synthetic command failure/);
    ctx.recorder.event('proof.reclaim', { clock: '2026-06-12T01:02:03.000Z', lossCount: 1, failedCommand: 'rejected' });
    return { ok: true };
  },
}];
