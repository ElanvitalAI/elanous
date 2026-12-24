// Replay the WATCH reading through trigger admission, and exercise an interrupted runner handoff.
import { join, resolve } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { claimLaunch, finishLaunch, loadRunTimeoutPolicy, recordLaunchPid } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { replayFoldedWindows } from './folded-windows-replay.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-LOOP-WINDOWS-FOLDED-2612222357',
  title: 'Folded window readings and isolated progress',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'folded');
    const db = openTriggerRegistry(root);
    try {
      const failedGraph = 'cron-away-tick-9c25';
      let clock = Date.parse('2026-12-23T01:00:00Z');
      const decl = readTriggerDecl('graphs/triggers/judge-butler.yaml', repo);
      const id = 'unrelated';
      registerTrigger(db, { ...decl, graphId: id, owner: 'SIM', group: 'SIM' }, { now: new Date(clock), packageRoot: repo });
      const alive = new Set([10000]);
      const stopped: number[] = [];
      let stopFails = true;
      const stages = new Map<string, { name: string; max: number; dedicated: boolean }>();
      stages.set(id, { name: 'initial', max: 0, dedicated: true });
      const deps = { ...tickDeps({ now: () => new Date(clock), postCard: async () => 'card', launcher: {
        root: repo, timeouts: loadRunTimeoutPolicy(), alive: (pid: number) => alive.has(pid), stop: (pid: number) => {
          stopped.push(pid);
          if (stopFails) throw new Error('process probe unavailable');
          alive.delete(pid); return 'stopped';
        },
        start: async () => ({ pid: 10001, pidStartedAt: new Date(clock).toISOString() }),
      } }, repo, root), tickLimit: 1, tickShort: undefined, tickStages: stages };
      // Initialize admission tables through the real tick, then model a completed
      // runner's still-live group retained across a process interruption.
      await tickTriggers(db, deps, { only: id });
      const started = new Date(clock).toISOString();
      claimLaunch(db, { runId: 'interrupted-run', graphId: failedGraph, window: started, attempt: 1, launchKey: 'interrupted', graphPath: join(repo, 'graphs/triggers/judge-butler.yaml'), startedAt: started, timeoutSec: 900, inputJson: '{}' });
      recordLaunchPid(db, 'interrupted-run', 10000, started);
      finishLaunch(db, 'interrupted-run', 'failed', started, 'runner failed');
      db.query('INSERT INTO tick_groups VALUES (?, ?, ?, ?)').run('interrupted-run', failedGraph, 10000, started);
      // Independent lane continues before expiry, while the failing job alone
      // holds its own lane. Then its own 900-second limit expires.
      stages.delete(id);
      stages.set(failedGraph, { name: 'failed', max: 1, dedicated: true });
      clock += 60_000;
      requestFire(db, id, new Date(clock));
      const before = await tickTriggers(db, deps, { only: id });
      if (!before.some(e => e.event === 'launched')) return simWorldFailure(`unrelated lane did not run during the hold: ${JSON.stringify(before)}`, 'line-stopped');
      stages.delete(failedGraph);
      clock += 15 * 60_000 + 1000;
      const next = 'unrelated-after';
      registerTrigger(db, { ...decl, graphId: next, owner: 'SIM2', group: 'SIM2' }, { now: new Date(clock), packageRoot: repo });
      requestFire(db, next, new Date(clock));
      const failedStop = await tickTriggers(db, deps, { only: next });
      if (failedStop.some(e => e.event === 'launched') || !alive.has(10000)) return simWorldFailure('failed stop freed an unverified group');
      stopFails = false;
      clock += 31_000;
      const events = await tickTriggers(db, deps, { only: next });
      const replay = await replayFoldedWindows(join(ctx.universeRoot, 'full-replay'));
      ctx.recorder.event('full-folded-replay', replay);
      if (JSON.stringify(replay.reading) !== JSON.stringify({ windows: 273, loops: 61, most: 'cron-away-tick-9c25 14, cron-harness-queue-tick-1435 14, cos-capacity 12' }))
        return simWorldFailure(`full replay readings: ${JSON.stringify(replay.reading)}`);
      if (replay.progress.length !== 30 || replay.progress.some(n => n !== 1)) return simWorldFailure(`progress each minute: ${JSON.stringify(replay.progress)}`);
      if (JSON.stringify(replay.stops) !== '[10000]' || !replay.after.some(e => e.event === 'launched')) return simWorldFailure(`recovery after expiry: ${JSON.stringify(replay)}`);
      if (JSON.stringify(replay.failure) !== JSON.stringify({ status: 'failed', error: 'synthetic failure' })) return simWorldFailure(`replay failure signal: ${JSON.stringify(replay.failure)}`);
      const again = await tickTriggers(db, deps, { only: next });
      const failure = db.query('SELECT status, error FROM graph_trigger_launches WHERE run_id = ?').get('interrupted-run');
      ctx.recorder.event('folded-replay', { before, failedStop, events, again, stopped, failure });
      if (!events.some(e => e.event === 'launched')) return simWorldFailure(`unrelated work remained blocked after expiry: ${JSON.stringify(events)}`, 'line-stopped');
      if (again.some(e => e.event === 'launched')) return simWorldFailure('repeated pass launched twice');
      if (stopped.length < 2 || stopped.some(pid => pid !== 10000)) return simWorldFailure(`wrong group stopped: ${JSON.stringify(stopped)}`);
      if (JSON.stringify(failure) !== JSON.stringify({ status: 'failed', error: 'runner failed' })) return simWorldFailure(`failure signal lost: ${JSON.stringify(failure)}`);
      return { ok: true };
    } finally { db.close(); }
  },
}];
