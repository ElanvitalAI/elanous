import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { admitLaneLaunch, listLaunches, loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const hungSensor = 'stage-slots';
const waitingSupervisor = 'waiting';
const sensors = [hungSensor, 'org-change-notify', 'silence-watch-agent'];
const minute = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TWO-TIER-CLOCK-REFLEX-THINK',
  title: 'Reflex sensors launch on schedule under a full think clock',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'versions', 'sim');
    const stateRoot = join(ctx.universeRoot, 'state');
    const source = resolve(import.meta.dir, '../../../..');
    mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    const pack = 'graphs/policies/trigger-registry.yaml';
    copyFileSync(join(source, pack), join(root, pack));
    const policy = loadRunTimeoutPolicy(join(root, pack));
    assert(policy.reserve && !policy.reserve.graphs.includes('stage-slots'));
    assert.equal(policy.reflex?.runTimeoutSec, 240);
    const full = Array.from({ length: 7 }, (_, i) => ({ graphId: 'sensor-' + i, live: true, lane: 'reflex' as const }));
    const overflow = admitLaneLaunch(policy, 'extra', 'reflex', full);
    assert(!overflow.ok && overflow.why.includes('reflex_lane.max=7 reached'));

    // Replay #44733's 12-slot incident with one carved supervisor slot and a fake process table.
    const start = Date.parse('2026-12-09T10:00:00Z');
    let now = start;
    let pid = 7000;
    const live = new Map<number, string>();
    const stopped: number[] = [];
    const deps: TriggerTickDeps = {
      now: () => new Date(now), vars: { stateRoot, seatState: root },
      runGraph: async () => { throw new Error('expected detached launch'); },
      postCard: async () => 'sim-card', scheduleAction: async () => {},
      launcher: {
        root, timeouts: { ...policy, hqMax: 12, startRate: undefined,
          reserve: { mode: 'carve', graphs: ['supervisor', waitingSupervisor], slots: 1, lagMin: 4, shedMax: 1, cardTo: 'SIM' } },
        start: async l => { live.set(++pid, l.graphId); return { pid, pidStartedAt: new Date(now).toISOString() }; },
        alive: p => live.has(p),
        stop: p => { stopped.push(p); live.delete(p); return 'stopped ' + p; },
      },
    };
    const db = openTriggerRegistry(stateRoot);
    const registered = { now: new Date(start - minute) };
    function think(graphId: string) {
      const file = 'graphs/triggers/' + graphId + '.yaml';
      writeFileSync(join(root, file), 'graph_id: ' + graphId + '\n');
      registerTrigger(db, { graphId, file, owner: 'SIM', cron: '0 * * * *', timeZone: 'UTC',
        goal: { kind: 'file-mtime', path: '{stateRoot}/' + graphId }, goalDeadlineMin: 60,
        maxAttempts: 2, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 120 }, registered);
    }
    try {
      think('supervisor');
      for (let i = 0; i < 11; i++) think('think-' + i);
      await tickTriggers(db, deps);
      assert.equal(live.size, 12);
      for (const run of listLaunches(db)) assert.equal(run.timeoutSec, 3600);
      think(waitingSupervisor);
      for (const id of sensors) {
        const file = 'graphs/triggers/' + id + '.yaml';
        copyFileSync(join(source, file), join(root, file));
        const decl = readTriggerDecl(file, root);
        assert.equal(decl.graphId, id);
        assert.equal(decl.lane, 'reflex');
        // Synchronize due windows, including the condition-driven silence watcher.
        registerTrigger(db, { ...decl, condition: undefined, cron: '* * * * *' }, registered);
      }
      let hung = 0;
      let hqDeferrals = 0;
      for (let m = 0; m <= 5; m++) {
        for (const [p, id] of live) if (sensors.includes(id) && p !== hung) live.delete(p);
        now = start + m * minute;
        const before = performance.now();
        const events = await tickTriggers(db, deps);
        const elapsed = performance.now() - before;
        assert(elapsed < 2000, 'driver exceeded 2 seconds');
        const sensorEvents = events.filter(e => sensors.includes(e.graphId));
        hqDeferrals += sensorEvents.filter(e => e.event === 'deferred' && e.detail?.includes('hq_max')).length;
        const launched = sensorEvents.filter(e => e.event === 'launched').map(e => e.graphId).sort();
        ctx.recorder.event('reflex.window', { minute: m, launched, hqDeferrals, elapsed });
        assert.deepEqual(launched, m < 2 ? ['org-change-notify', 'silence-watch-agent', 'stage-slots']
          : ['org-change-notify', 'silence-watch-agent']);
        if (m === 0) assert(events.some(e => e.graphId === waitingSupervisor && e.event === 'deferred' && e.detail?.includes('hq_max=12')));
        if (m === 1) {
          const run = listLaunches(db).find(l => l.graphId === hungSensor && l.status === 'running');
          assert(run?.pid && run.timeoutSec === 240);
          hung = run.pid;
        }
        if (m === 5) {
          assert(events.some(e => e.event === 'supervisor-starved'));
          assert(events.some(e => e.event === 'shed' && e.graphId.startsWith('think-')));
        }
        if (hung) assert(live.has(hung), 'sensor stopped before exceeding its cap');
      }
      assert.equal(hqDeferrals, 0);
      // The registry stops a run on the first poll strictly past its cap.
      now++;
      const events = await tickTriggers(db, deps, { only: hungSensor });
      assert(events.some(e => e.event === 'run-timeout' && e.graphId === hungSensor));
      assert.equal(stopped.at(-1), hung);
      assert(!live.has(hung));
      ctx.recorder.event('reflex.timeout', { hung, stopped, hqDeferrals });
      return { ok: true };
    } finally { db.close(); }
  },
}];
