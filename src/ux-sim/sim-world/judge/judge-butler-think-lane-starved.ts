import { resolve } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BUTLER-THINK-LANE-STARVED',
  title: 'Judge-butler launches while all ordinary think children remain active',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const now = new Date('2026-12-20T08:06:00Z');
    const judge = readTriggerDecl('graphs/triggers/judge-butler.yaml', repo);
    const started: string[] = [];
    const deps = tickDeps({
      now: () => now, isolate: null, postCard: async () => 'card',
      launcher: {
        root: repo, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'stopped',
        async start(row) {
          started.push(row.graphId);
          return { pid: 1000 + started.length, pidStartedAt: now.toISOString() };
        },
      },
    }, repo, ctx.universeRoot);
    deps.vars.seatState = ctx.universeRoot;
    const db = openTriggerRegistry(ctx.universeRoot);
    async function fire(graphId: string) {
      registerTrigger(db, graphId === judge.graphId ? judge : { ...judge, graphId, owner: graphId, group: graphId }, { now, packageRoot: repo });
      requestFire(db, graphId, now);
      const events = await tickTriggers(db, deps, { only: graphId });
      ctx.recorder.event('trigger.tick', { graphId, events });
      return events;
    }
    const limit = deps.tickLimit!;
    try {
      if (judge.lane === 'reflex') return { ok: false, diff: 'Judge must retain think timeouts' };
      for (let i = 0; i < limit; i++) {
        const events = await fire('ordinary-' + i);
        if (started[i] !== 'ordinary-' + i) return { ok: false, diff: 'Failed to fill the ordinary slots: ' + JSON.stringify(events) };
      }
      const events = await fire('judge-butler');
      if (started[limit] !== 'judge-butler' || !events.some(e => e.event === 'launched'))
        return { ok: false, diff: 'Expected judge launch at the full limit, got ' + JSON.stringify(events) };
      const overflow = await fire('overflow');
      return started.length === limit + 1 && overflow.some(e => e.event === 'deferred' &&
        e.detail?.includes(`run_concurrency.tick_spawn: ${limit}/${limit} children`))
        ? { ok: true }
        : { ok: false, diff: 'Ordinary overflow must still defer at the full limit' };
    } finally {
      db.close();
    }
  },
}];
