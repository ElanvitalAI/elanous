import { Command } from 'commander';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { readIsolation, recordChild, recordInProcessDurations } from '../../../loops/trigger-row-isolate.js';
import type { SimWorldScenario } from '../types.js';

const policy = { budgetMs: 600, quarantineAfter: 2, releaseAfter: 10, childTimeoutMs: 240_000 };
const at = '2026-12-08T09:00:30.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-E91F16FEA7078B85865E-REST-REMAINING',
  title: 'A manual tick leaves a live isolated child in ownership',
  async run({ universeRoot, recorder }) {
    const db = openTriggerRegistry(universeRoot);
    try {
      const graphId = 'sim-slow';
      const decl: TriggerDecl = { graphId, file: 'graphs/triggers/sim-slow.yaml', owner: 'SIM-OWNER', cron: '* * * * *', timeZone: 'UTC',
        goal: { kind: 'file-mtime', path: '{stateRoot}/goals/sim-slow.json' }, goalDeadlineMin: 5, maxAttempts: 3, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 30 };
      registerTrigger(db, decl, { now: new Date(at) });
      const durations = new Map([['sim-slow', 1200]]);
      const strikes = [recordInProcessDurations(db, durations, policy, at)[0]?.event, recordInProcessDurations(db, durations, policy, at)[0]?.event];
      recordChild(db, 'sim-slow', 7000, '2026-12-08T09:02:00.000Z', at);
      const launches: string[] = [];
      const isolate = { policy, launch: async (id: string) => { launches.push(id); return { pid: 7001, pidStartedAt: at }; }, alive: (pid: number) => pid === 7000 || pid === process.pid, stop: () => '' };
      const proc = { startMs: (pid: number) => pid === process.pid ? Date.parse('2026-12-08T09:03:00Z') : null, command: () => 'bun elanous.mjs loop trigger tick', kill: () => {}, toleranceMs: 5000 };
      const owners: (number | null | undefined)[] = [];
      for (const minute of [3, 4]) {
        const p = new Command().exitOverride();
        registerTriggerCommands(p.command('loop'), { stateRoot: universeRoot, now: () => new Date(Date.parse(at) + minute * 60_000), launcher: null, hqGate: null, outcomes: {},
          runGraph: async (_d: unknown, _i: unknown, runId: string) => ({ status: 'done', runId }), postCard: async () => 'c', tickLockProcess: proc, isolate } as never);
        await p.parseAsync(['loop', 'trigger', 'tick', '--only', 'sim-slow', '--state-root', universeRoot, '--json'], { from: 'user' });
        owners.push(readIsolation(db).get('sim-slow')?.childPid);
      }
      await tickTriggers(db, { now: () => new Date('2026-12-08T09:05:30.000Z'), vars: { seatState: universeRoot, stateRoot: universeRoot }, postCard: async () => 'c', scheduleAction: async () => {},
        runGraph: async (_d, _i, runId) => ({ status: 'done', runId }), isolate } as TriggerTickDeps);
      const seen = { strikes, owners, launches, isolated: readIsolation(db).get('sim-slow')?.isolated };
      const want = { strikes: ['row-slow', 'row-isolated'], owners: [7000, 7000], launches: [], isolated: true };
      recorder.event('trigger.owner', seen);
      return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'Isolation or child ownership changed', diff: JSON.stringify({ seen, want }) };
    } finally { db.close(); }
  },
}];
