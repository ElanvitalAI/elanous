import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TICK-SPAWN-REFLEX-STARVATION-PROOF',
  title: 'Gate desk dispatches in one tick under six live think children',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = resolve(import.meta.dir, '../../../..');
    const now = new Date('2026-12-20T06:00:00Z');
    const desk = readTriggerDecl('graphs/triggers/gate-desk.yaml', repo);
    const db = openTriggerRegistry(root);
    try {
      let pid = 1000;
      const deps = tickDeps({
        now: () => now, postCard: async () => 'card', hqGate: null, isolate: null,
        launcher: {
          root: repo,
          // Hold every runner open. Remove unrelated start-rate and supervisor reservations.
          timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined },
          alive: () => true, stop: () => 'stopped',
          async start(row) {
            if (row.graphId === desk.graphId) {
              liveDispatch(root, now.getTime(), { room: () => [{ host: 'worker', free: 1 }], launch: () => ++pid });
            }
            return { pid: ++pid, pidStartedAt: now.toISOString() };
          },
        },
      }, repo, root);
      deps.vars.seatState = root;
      // Replay six ordinary slots independently of live capacity and dedicated stage reservations.
      deps.tickLimit = 6;
      async function fire(graphId: string, decl = desk, expected = 'launched') {
        // A manual window replaces the wall-clock predicate, retaining the declared lane.
        registerTrigger(db, { ...decl, graphId, condition: undefined }, { now, packageRoot: repo });
        requestFire(db, graphId, now);
        const events = await tickTriggers(db, deps, { only: graphId });
        ctx.recorder.event('tick', { graphId, events });
        const result = events.find(e => e.graphId === graphId && (e.event === 'launched' || e.event === 'deferred'));
        const actual = result?.event === 'deferred' ? result.detail?.split(' — ')[0] : result?.event;
        if (actual !== expected) throw new Error(graphId + ' expected ' + expected + ', got ' + JSON.stringify(events));
      }

      const think = { ...desk, lane: undefined };
      for (let i = 0; i < 6; i++) await fire('think-' + i, think);
      submit(liveDeskStore(root), loadJobKinds(), {
        kind: 'land-run', by: 'SIM', params: { pr: '1', head: 'a'.repeat(40), n: '1', retry: '0' },
      }, now.getTime());
      await fire('gate-desk');
      const report = JSON.parse(readFileSync(join(root, 'gate-desk/last-dispatch.json'), 'utf8'));
      ctx.recorder.event('dispatch', { launched: report.launched });
      if (report.launched.length !== 1 || report.launched[0].kind !== 'land-run')
        return simWorldFailure('Expected one land-run in the first desk window');

      for (const id of ['stage-slots', 'hand-pool', 'org-change-notify'])
        await fire(id, readTriggerDecl('graphs/triggers/' + id + '.yaml', repo));
      for (let i = 0; i < 3; i++) await fire('sensor-' + i);
      await fire('sensor-overflow', desk, 'run_concurrency.reflex_lane.max=7 reached (7 children)');
      await fire('think-overflow', think, 'run_concurrency.tick_spawn: 6/6 children');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      db.close();
    }
  },
}];
