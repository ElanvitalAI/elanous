import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorOverflowFleet, elanGoalId } from '../../../kit/fleet-conductor/external-goal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'CLEAR-FU-48777';
const PR = 49655;
const REVIEW_HEAD = '7af73f9fe458458a0a002842de8fe0650bf53fe1';
const BINDING = '칸: CLEAR-FU-48777 · SCENE-AUTHOR-C7F7BE9A61B5D8A6FE8A5427';
const goalId = elanGoalId('clear-fu-48777', ID);

type GoalRecord = Record<string, {
  id: string;
  status: string;
  pr?: number;
  why?: string;
  attempts?: number;
  title?: string;
  goal?: string;
}>;

const readGoals = (dir: string): GoalRecord => {
  const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals?: GoalRecord };
  return ledger.goals ?? {};
};

const scenario: SimWorldScenario = {
  id: 'GOAL-CLEAR-FU-48777-PROOF',
  title: 'CLEAR-FU-48777 stays pinned after a failed capsule and an open PR',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {
      [goalId]: {
        id: goalId,
        version: '0.4.31',
        kind: 'implement',
        external: true,
        world: 'ops',
        priority: 'P0',
        title: ID,
        goal: ID,
        done: 'the PR is open and the fleet can harvest the result',
        route: 'goal',
        why: 'first capsule failed after opening a PR',
        status: 'failed',
        attempts: 1,
        at: '2026-12-21T12:00:00.000Z',
        triedHosts: [],
        pr: PR,
      },
    } }));

    const fleet = conductorOverflowFleet({
      dir,
      staleMin: 30,
      policy: {} as never,
      world: 'ops',
      version: '0.4.31',
      runId: 'clear-fu-48777-scene',
    });
    const result = await fleet.spawn({ target: 'child-harness', goal: ID, owner: 'clear-fu-48777' } as never);
    const collected = result.ok ? await fleet.collect(result.workerId) : null;
    const row = readGoals(dir)[goalId];
    const observed = {
      goal: ID,
      placedAgain: result.ok && result.driver === 'conductor' && result.workerId === `conductor:${goalId}`,
      harvest: collected && 'final' in collected ? `${collected.state}:${collected.final}` : 'refused',
      status: row?.status ?? 'unknown',
      pr: row?.pr ?? null,
      why: row?.why ?? null,
      reviewHead: REVIEW_HEAD,
      binding: BINDING,
    };
    const expected = {
      goal: ID,
      placedAgain: true,
      harvest: 'failed:true',
      status: 'failed',
      pr: PR,
      why: 'first capsule failed after opening a PR',
      reviewHead: REVIEW_HEAD,
      binding: BINDING,
    };
    ctx.recorder.event('clear-fu-48777.proof', observed);
    if (JSON.stringify(observed) !== JSON.stringify(expected)) {
      return simWorldFailure(`CLEAR-FU-48777 evidence mismatch: ${JSON.stringify({ observed, expected })}`);
    }
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
