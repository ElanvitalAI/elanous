import { resolve } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-BUTLER-THINK-LANE-STARVED',
  title: 'Judge-butler launches while six ordinary think children remain active',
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
      registerTrigger(db, graphId === judge.graphId ? judge : { ...judge, graphId, owner: graphId }, { now, packageRoot: repo });
      requestFire(db, graphId, now);
      const events = await tickTriggers(db, deps, { only: graphId });
      ctx.recorder.event('trigger.tick', { graphId, events });
      return events;
    }
    try {
      if (judge.lane === 'reflex') return { ok: false, diff: 'Judge must retain think timeouts' };
      for (let i = 0; i < 6; i++) {
        await fire('ordinary-' + i);
        if (started[i] !== 'ordinary-' + i) return { ok: false, diff: 'Failed to fill six ordinary slots' };
      }
      const events = await fire('judge-butler');
      if (started[6] !== 'judge-butler' || !events.some(e => e.event === 'launched'))
        return { ok: false, diff: 'Expected judge launch at 6/6, got ' + JSON.stringify(events) };
      const overflow = await fire('overflow');
      return started.length === 7 && overflow.some(e => e.event === 'deferred' &&
        e.detail?.includes('run_concurrency.tick_spawn: 6/6 children'))
        ? { ok: true }
        : { ok: false, diff: 'Ordinary overflow must still defer at 6/6' };
    } finally {
      db.close();
    }
  },
}];
