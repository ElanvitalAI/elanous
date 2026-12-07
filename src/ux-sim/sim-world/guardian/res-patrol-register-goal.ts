import { utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveRegisterSupervised } from '../../../kit/supervised-graphs/index.js';
import { goalHolds, listTriggers, openTriggerRegistry, type TriggerDecl } from '../../../loops/trigger-registry.js';
import { patrolStatePath, runResPatrolWith, type PatrolRunDeps } from '../../../res-policy/patrol-run.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const packageRoot = resolve(import.meta.dir, '../../../..');
const graphId = 'res-patrol';
const declaration = `graphs/ops/${graphId}.yaml`;
const expectedGoal: TriggerDecl['goal'] = { kind: 'file-mtime', path: '{stateRoot}/loops/res-patrol/state.json' };
const window = '2026-12-06T00:00:00.000Z';
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-RES-PATROL-REGISTER-GOAL',
  title: 'Guardian registers RES patrol live and only a fresh persisted patrol tick satisfies the goal',
  async run({ universeRoot, recorder }) {
    const registration = liveRegisterSupervised(packageRoot, universeRoot, declaration);
    if (!registration.ok) return fail('registration-refused', registration.line);

    const db = openTriggerRegistry(universeRoot);
    const rows = (() => {
      try { return listTriggers(db); } finally { db.close(); }
    })();
    const [row] = rows;
    if (rows.length !== 1 || row?.graphId !== graphId || row.stage !== 'live'
      || row.supervisor !== 'guardian' || row.goal.kind !== expectedGoal.kind || row.goal.path !== expectedGoal.path) {
      return fail('registration-contract', JSON.stringify(rows));
    }
    recorder.event('res-patrol.registered', { graph: row.graphId, stage: row.stage });

    const vars = { stateRoot: universeRoot, seatState: universeRoot };
    const check = (phase: string) => {
      const { ok } = goalHolds(row, window, vars);
      recorder.event('res-patrol.goal', { phase, ok });
      return ok;
    };
    const now = new Date(window);
    const stale = new Date(now.getTime() - 1_000);
    const path = patrolStatePath(universeRoot);
    const deps: PatrolRunDeps = {
      now: () => now,
      config: () => ({ mode: 'live' }),
      ledger: () => [],
      processTable: () => [{ pid: 501, ppid: 1, pgid: 501, stat: 'S', tty: '?', rssKb: 1024, command: 'sleep' }],
      localHost: () => 'synthetic-host',
      inflightDir: () => join(universeRoot, 'inflight'),
      alive: () => false,
      cloud: async () => [],
      credentials: async () => [],
      statePath: () => path,
      applyReap: async () => { throw new Error('Unexpected reap'); },
      runVmCommand: () => { throw new Error('Unexpected VM command'); },
      recordDecision: () => { throw new Error('Unexpected resource decision'); },
      postCard: () => { throw new Error('Unexpected card'); },
    };

    if (check('missing')) return fail('missing-goal', 'An absent patrol state satisfied the goal');
    await runResPatrolWith({ ...deps, now: () => stale });
    utimesSync(path, stale, stale);
    if (check('stale')) return fail('stale-goal', 'A previous patrol state satisfied the current goal');
    await runResPatrolWith(deps, { dryRun: true });
    if (check('dry-run')) return fail('dry-run-goal', 'A dry run refreshed the goal evidence');
    const patrol = await runResPatrolWith(deps);
    if (patrol.mode !== 'live' || patrol.outcome !== 'ok') return fail('patrol-failed', JSON.stringify(patrol));
    return check('live') ? { ok: true } : fail('fresh-goal', 'The live patrol did not refresh the goal evidence');
  },
}];
