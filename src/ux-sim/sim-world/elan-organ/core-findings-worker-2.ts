import assert from 'node:assert/strict';
import { createFleetPool, loadFleetPoolPolicy, type AttemptContext, type TaskResult } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-WORKER-2', title: 'Evicted work retains its reservation until settlement',
  async run(ctx) {
    for (const action of ['lease', 'cancel', 'timeout'] as const) {
      let now = 1000, rss = 900;
      const runs = new Map<string, { ctx: AttemptContext; finish: (result: TaskResult) => void }>();
      const p = loadFleetPoolPolicy();
      const pool = createFleetPool({ captain: 'owner', deliver() {}, policy: { ...p, leaseTtlS: action === 'timeout' ? 999999 : 1 }, ports: {
        now: () => now, account: () => ({ concurrency: null, factor: 1 }), store: key => key,
        bodies: () => [{ id: 'body', host: 'host', kind: 'in-process', universe: 'test', online: true,
          ramFreeMb: 2000, freeSlots: 100, rssByLevel: { L0: { rssMb: rss, at: now } } }],
        run: (env, _body, attempt) => new Promise(finish => { runs.set(env.taskId, { ctx: attempt, finish }); }),
      } });
      const launch = (taskId: string, origin: string) => pool.launch({ taskId, description: taskId, prompt: '', payer: null,
        universe: 'test', bodies: ['in-process'], isolationLevel: 'L0' }, origin);
      launch('victim', 'victim-origin');
      rss = 1900; pool.tick();
      assert.equal(runs.get('victim')?.ctx.signal.aborted, true, `${action}: evicted`);
      if (action === 'cancel') pool.cancel('cancel victim', 'victim-origin');
      else { now += action === 'lease' ? 2000 : 24 * 60 * 60 * 1000; pool.tick(); }
      rss = 900;
      const next = launch('next', 'other-origin');
      assert.equal(next.accepted && next.placement.kind, 'wait', `${action}: reservation blocks admission`);
      assert.equal(runs.has('next'), false, `${action}: no excess execution`);
      runs.get('victim')!.finish({ ok: false, output: 'settled' });
      await Promise.resolve();
      assert.equal(runs.has('next'), true, `${action}: admission resumes after settlement`);
      pool.cancel('scene complete');
      ctx.recorder.event('memory.reservation', { action, blocked: true, releasedAfterSettlement: true });
    }
    return { ok: true };
  },
}];
