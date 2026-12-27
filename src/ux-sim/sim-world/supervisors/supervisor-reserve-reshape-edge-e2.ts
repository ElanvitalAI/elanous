// A real trigger retry with a fake launcher and a partitioned supervisor reserve.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { admitLaunch, listLaunches, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const memberId = 'sim-member';
const ordinaryId = 'sim-ordinary';
const t0 = Date.parse('2026-12-10T00:00:00Z');
const policy: RunTimeoutPolicy = { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 2,
  reserve: { slots: 1, graphs: [memberId, 'other'], lagMin: 20, shedMax: 2, cardTo: 'SIM', mode: 'partition' } };
const decl = (graphId: string): TriggerDecl => ({ graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM', cron: '0 * * * *', timeZone: 'UTC',
  goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 120 });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPERVISOR-RESERVE-RESHAPE-EDGE-E2', title: 'A member retry holds the ordinary share, never the reserve',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'version');
    mkdirSync(join(root, 'graphs', 'triggers'), { recursive: true });
    for (const id of [memberId, 'other']) writeFileSync(join(root, 'graphs', 'triggers', `${id}.yaml`), `graph_id: ${id}\n`);
    const stateRoot = join(ctx.universeRoot, 'state');
    const db = openTriggerRegistry(stateRoot);
    let clock = t0; let starts = 0; let pid = 100;
    const deps: TriggerTickDeps = { now: () => new Date(clock), vars: { stateRoot, seatState: ctx.universeRoot },
      runGraph: async () => { throw new Error('unexpected in-process run'); }, postCard: async () => 'card', scheduleAction: async () => {},
      launcher: { root, timeouts: policy, start: async row => {
        if (row.graphId === memberId && starts++ === 0) throw new Error('synthetic first failure');
        return { pid: pid++, pidStartedAt: new Date(clock).toISOString() };
      }, alive: () => true, stop: () => 'stopped' } };
    try {
      registerTrigger(db, decl(memberId), { now: new Date(t0 - 60_000) });
      const first = await tickTriggers(db, deps);
      if (!first.some(e => e.graphId === memberId && e.event === 'retry-scheduled')) return simWorldFailure('first failure did not schedule retry', JSON.stringify(first));
      // A retry cannot enter a free reserve when the ordinary share is already full.
      const fullOrdinary = [{ graphId: ordinaryId, live: true }];
      if (admitLaunch(policy, memberId, fullOrdinary, 2).ok !== false || admitLaunch(policy, memberId, fullOrdinary, 1).ok !== true) {
        return simWorldFailure('retry selected the reserve instead of the pinned ordinary share', 'ordinary share full');
      }
      clock += 30_000;
      await tickTriggers(db, deps);
      const retry = listLaunches(db).find(l => l.graphId === memberId && l.status === 'running');
      if (!retry || retry.attempt !== 2) return simWorldFailure('member retry was not running on attempt 2', JSON.stringify(listLaunches(db)));
      // Probe the actual admission door with the real running holder: ordinary is full, reserve remains free.
      const holders = [{ graphId: retry.graphId, live: true, attempt: retry.attempt }];
      const ordinary = admitLaunch(policy, 'ordinary', holders);
      const reserve = admitLaunch(policy, 'other', holders);
      ctx.recorder.event('retry.holder', { attempt: retry.attempt, ordinary, reserve });
      if (ordinary.ok !== false || reserve.ok !== true) return simWorldFailure('retry did not remain pinned to the ordinary share', JSON.stringify({ ordinary, reserve }));
      registerTrigger(db, decl('other'), { now: new Date(t0 - 60_000) });
      const next = await tickTriggers(db, deps);
      const running = listLaunches(db).filter(l => l.status === 'running').map(l => `${l.graphId}:${l.attempt}`).sort();
      if (JSON.stringify(running) !== JSON.stringify(['other:1', 'sim-member:2'])) return simWorldFailure('reserve was not available to the first-attempt member', JSON.stringify({ running, next }));
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0 });
      return { ok: true, reason: 'The retry holds the ordinary share and another member uses the reserve.' };
    } finally { db.close(); }
  },
}];
