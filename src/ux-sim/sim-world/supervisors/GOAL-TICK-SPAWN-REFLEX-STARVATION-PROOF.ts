import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Ctx = Parameters<SimWorldScenario['run']>[0];
/** `slots`: a fixed number of ordinary slots instead of the one the live policy has. */
async function replay(ctx: Ctx, root: string, slots?: number): ReturnType<SimWorldScenario['run']> {
    const repo = resolve(import.meta.dir, '../../../..');
    const now = new Date('2026-12-20T06:00:00Z');
    const desk = readTriggerDecl('graphs/triggers/gate-desk.yaml', repo);
    mkdirSync(root, { recursive: true });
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
      if (slots !== undefined) deps.tickLimit = slots;
      const limit = deps.tickLimit;
      const short = deps.tickShort;
      const reflexMax = deps.launcher?.timeouts.reflex?.max;
      if (limit === undefined || !short || reflexMax === undefined) throw new Error('Expected loaded tick, short and reflex policies; observed a missing policy.');
      const history = (graphId: string, duration: number) => {
        const end = new Date(now.getTime() - 1000).toISOString();
        const start = new Date(now.getTime() - 1000 - duration).toISOString();
        db.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, ended_at, input_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)` )
          .run('history-' + graphId, graphId, start, 1, 'history-' + graphId, join(repo, 'graphs/triggers/gate-desk.yaml'), start, Math.ceil(duration / 1000) + 1, 'done', end, '{}');
      };
      async function fire(graphId: string, decl = desk, expected = 'launched') {
        // A manual window replaces the wall-clock predicate, retaining the declared lane.
        registerTrigger(db, { ...decl, graphId, condition: undefined }, { now, packageRoot: repo });
        requestFire(db, graphId, now);
        const events = await tickTriggers(db, deps, { only: graphId });
        ctx.recorder.event('tick', { graphId, events });
        const result = events.find(e => e.graphId === graphId && (e.event === 'launched' || e.event === 'deferred'));
        const actual = result?.event === 'deferred' ? result.detail?.split(' — ')[0] : result?.event;
        if (actual !== expected) throw new Error(`${graphId} expected ${expected}, observed ${actual ?? 'no result'}; events ${JSON.stringify(events)}.`);
      }

      const think = { ...desk, lane: undefined };
      for (let i = 0; i < limit; i++) { history('think-' + i, short.limitMs + 60_000); await fire('think-' + i, think); }
      submit(liveDeskStore(root), loadJobKinds(), {
        kind: 'land-run', by: 'SIM', params: { pr: '1', head: 'a'.repeat(40), n: '1', retry: '0' },
      }, now.getTime());
      await fire('gate-desk');
      const recorded = db.query("SELECT COUNT(*) AS n FROM graph_trigger_launches WHERE graph_id = ? AND status = 'running'").get('gate-desk') as { n: number };
      if (recorded.n !== 1) throw new Error(`Gate desk exported tick expected one running launch ledger row, observed ${recorded.n}.`);
      const report = JSON.parse(readFileSync(join(root, 'gate-desk/last-dispatch.json'), 'utf8'));
      ctx.recorder.event('dispatch', { launched: report.launched });
      if (report.launched.length !== 1 || report.launched[0].kind !== 'land-run')
        return simWorldFailure(`Desk expected one land-run in the first window, observed ${JSON.stringify(report.launched)}.`);

      for (const id of ['stage-slots', 'hand-pool', 'org-change-notify'])
        await fire(id, readTriggerDecl('graphs/triggers/' + id + '.yaml', repo));
      const namedReflex = ['gate-desk', 'stage-slots', 'hand-pool', 'org-change-notify'].filter(id => !deps.tickStages?.get(id)?.dedicated).length;
      for (let i = 0; i < reflexMax - namedReflex; i++) await fire('sensor-' + i);
      await fire('sensor-overflow', desk, `run_concurrency.reflex_lane.max=${reflexMax} reached (${reflexMax} children)`);
      history('think-overflow', short.limitMs + 60_000);
      await fire('think-overflow', think, `run_concurrency.tick_spawn: ${limit}/${limit} children`);

      if (slots !== undefined) return { ok: true };
      // A separate universe leaves ordinary capacity free while the short share is full.
      const shareRoot = join(root, 'short-share');
      mkdirSync(shareRoot, { recursive: true });
      const shareDb = openTriggerRegistry(shareRoot);
      try {
        const shareDeps = tickDeps({ now: () => now, postCard: async () => 'card', hqGate: null, isolate: null,
          launcher: { root: repo, timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined },
            alive: () => true, stop: () => 'stopped', load: () => ({ load1: 0, ncpu: 8 }),
            async start() { return { pid: ++pid, pidStartedAt: now.toISOString() }; } } }, repo, shareRoot);
        const share = shareDeps.tickShort;
        if (!share) throw new Error('Expected short policy, observed missing policy.');
        const shareFire = async (id: string) => {
          registerTrigger(shareDb, { ...think, graphId: id, condition: undefined }, { now, packageRoot: repo });
          requestFire(shareDb, id, now);
          const events = await tickTriggers(shareDb, shareDeps, { only: id });
          const result = events.find(e => e.graphId === id && (e.event === 'launched' || e.event === 'deferred'));
          ctx.recorder.event('short-share-tick', { id, events });
          return result;
        };
        const shortHistory = (id: string) => {
          const end = new Date(now.getTime() - 1000).toISOString();
          const start = new Date(now.getTime() - 2000).toISOString();
          shareDb.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, ended_at, input_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)` )
            .run('history-' + id, id, start, 1, 'history-' + id, join(repo, 'graphs/triggers/gate-desk.yaml'), start, 2, 'done', end, '{}');
        };
        for (let i = 0; i < share.max; i++) {
          shortHistory('short-' + i);
          const result = await shareFire('short-' + i);
          if (result?.event !== 'launched') throw new Error(`short-${i} expected launched, observed ${JSON.stringify(result)}.`);
        }
        shortHistory('short-overflow');
        const blocked = await shareFire('short-overflow');
        const reason = `run_concurrency.short_share: ${share.max}/${share.max} children`;
        if (blocked?.event !== 'deferred' || !blocked.detail?.startsWith(reason + ' — '))
          throw new Error(`short-overflow expected deferred ${reason}, observed ${JSON.stringify(blocked)}.`);
        const end = new Date(now.getTime() - 1000).toISOString();
        const start = new Date(now.getTime() - 1000 - share.limitMs - 60_000).toISOString();
        shareDb.query(`INSERT INTO graph_trigger_launches (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, ended_at, input_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)` )
          .run('history-long', 'long-with-room', start, 1, 'history-long', join(repo, 'graphs/triggers/gate-desk.yaml'), start, Math.ceil((share.limitMs + 60_000) / 1000) + 1, 'done', end, '{}');
        const long = await shareFire('long-with-room');
        if (long?.event !== 'launched') throw new Error(`long-with-room expected launched, observed ${JSON.stringify(long)}.`);
      } finally { shareDb.close(); }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      db.close();
    }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TICK-SPAWN-REFLEX-STARVATION-PROOF',
  title: 'Gate desk dispatches in one tick under six live think children',
  async run(ctx) {
    const live = await replay(ctx, ctx.universeRoot);
    // the case this scene was written for, whatever the policy says today: six ordinary slots, all taken
    return live.ok ? replay(ctx, join(ctx.universeRoot, 'six-slots'), 6) : live; // not-policy: the count of the incident
  },
}];
