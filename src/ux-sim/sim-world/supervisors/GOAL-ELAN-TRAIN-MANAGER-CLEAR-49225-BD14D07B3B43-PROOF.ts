// GOAL-ELAN-TRAIN-MANAGER-CLEAR-49225-BD14D07B3B43-PROOF
// A condition claim used to commit last_fire_at before its fire row. A process that stopped in that gap left a claim
// and no run, and an absolute phase clock (maxWaitAt) then returned forever from `state.last_fire_at`. The claim and
// the fire row now commit together, and a restart releases a claim that has no fire row so the phase fires once.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type ConditionDecl, type TriggerDecl,
  type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const DEADLINE = '2026-11-26T08:30:00Z';
const GRAPH = 'train-manager-phase';
const GRAPH_NO_GOAL = 'train-manager-phase-no-goal';

function phaseTrigger(graphId: string, goalPath: string): TriggerDecl {
  const condition: ConditionDecl = {
    predicate: { kind: 'watch', watch: 'pr-merged:999' },
    cooldownMin: 0, maxWaitAt: DEADLINE, onMaxWait: 'fire',
  };
  return {
    graphId, file: 'graphs/triggers/sim.yaml', owner: 'SIM-OWNER', condition,
    goal: { kind: 'ledger-line', path: goalPath, contains: 'phase-advanced' },
    goalDeadlineMin: 30, maxAttempts: 1, backoffSec: [60], cutoverAfter: 2, staleAfterMin: 30,
  };
}

/** Re-open the registry the way a restarted tick process does, and run one tick of the phase clock. */
async function restartedTick(stateRoot: string, at: string, runs: string[], goalToWrite?: string): Promise<Database> {
  const db = openTriggerRegistry(stateRoot);
  const deps: TriggerTickDeps = {
    now: () => new Date(at),
    probes: {
      now: () => new Date(at), watch: async () => null, mtimeMs: () => null, readJson: () => undefined,
      readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
      handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
    },
    vars: { seatState: join(stateRoot, 'seat'), stateRoot },
    runGraph: async (decl, input, runId) => {
      runs.push(`${decl.graphId} ${input.window} ${input.reason ?? ''}`);
      if (decl.graphId === GRAPH && goalToWrite) writeFileSync(goalToWrite, 'phase-advanced');
      return { status: 'done', runId };
    },
    postCard: async () => 'card', scheduleAction: async () => {},
  };
  await tickTriggers(db, deps);
  return db;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-49225-BD14D07B3B43-PROOF',
  title: 'A maxWaitAt claim left without its fire row recovers on restart and the phase fires once',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    mkdirSync(join(stateRoot, 'seat'), { recursive: true });
    const goalPath = join(stateRoot, 'phase-goal.txt');
    const noGoalPath = join(stateRoot, 'phase-no-goal.txt');
    const planted = openTriggerRegistry(stateRoot);
    try {
      for (const [id, path] of [[GRAPH, goalPath], [GRAPH_NO_GOAL, noGoalPath]] as const) {
        registerTrigger(planted, phaseTrigger(id, path), { now: new Date('2026-11-26T07:00:00Z') });
        // The interrupted process: last_fire_at is committed, the fire row never was.
        planted.query('INSERT OR IGNORE INTO graph_trigger_conditions (graph_id) VALUES (?)').run(id);
        planted.query('UPDATE graph_trigger_conditions SET fired_key = ?, last_fire_at = ? WHERE graph_id = ?')
          .run(`max-wait@${DEADLINE}`, new Date(DEADLINE).toISOString(), id);
      }
    } finally { planted.close(); }

    const goalExistedBefore = existsSync(goalPath);
    const runs: string[] = [];
    const recovered = await restartedTick(stateRoot, DEADLINE, runs, goalPath);
    const recoveredFires = listFires(recovered, GRAPH);
    const noGoalFires = listFires(recovered, GRAPH_NO_GOAL);
    recovered.close();
    // A later restart must not advance the phase again. The goal check closes the one fire.
    const later = await restartedTick(stateRoot, '2026-11-26T10:30:00Z', runs, goalPath);
    try {
      const fires = listFires(later, GRAPH);
      ctx.recorder.event('phase-claim-recovered', {
        goalExistedBefore,
        goalCreatedAtRuntime: existsSync(goalPath),
        runs,
        recovered: recoveredFires.map(f => f.status),
        noGoal: noGoalFires.map(f => f.status),
        fires: fires.map(f => f.status),
      });
      const once = !goalExistedBefore && existsSync(goalPath)
        && runs.filter(r => r.startsWith(`${GRAPH} `)).length === 1
        && recoveredFires.length === 1 && recoveredFires[0]?.status === 'done'
        && noGoalFires.length === 1 && noGoalFires[0]?.status === 'dispatched'
        && fires.length === 1 && fires[0]?.status === 'done';
      return once
        ? { ok: true }
        : { ok: false, diff: `expected runtime goal creation, one done fire, and no-goal staying dispatched; got goalExistedBefore=${goalExistedBefore} goalCreated=${existsSync(goalPath)} runs=${JSON.stringify(runs)} recovered=${JSON.stringify(recoveredFires)} noGoal=${JSON.stringify(noGoalFires)} fires=${JSON.stringify(fires)}` };
    } finally { later.close(); }
  },
}];
