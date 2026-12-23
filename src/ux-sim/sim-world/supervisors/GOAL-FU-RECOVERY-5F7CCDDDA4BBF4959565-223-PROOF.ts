import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import {
  loadFleetConductorPolicy,
  nodeAutopsy,
  nodeHarvest,
  nodePlace,
  readLedger,
  type BatchGoalRow,
  type ConductorPorts,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const CANONICAL_ID = 'GOAL-FU-RECOVERY-05FA5AA32A9EB3C0C9E6-9-PROOF';
const GOAL_ID = 'FU-RECOVERY-5F7CCDDDA4BBF4959565-223';

async function proof(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // C1: #49211 (host verdicts compared only within identical train batches) is already
  // proved by supervisors/GOAL-FU-RECOVERY-05FA5AA32A9EB3C0C9E6-9-PROOF on main.
  const rows = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.filter(r => r.id === CANONICAL_ID);
  if (rows.length !== 1) {
    return simWorldFailure(`Expected ${CANONICAL_ID} in supervisors pack, found ${JSON.stringify(rows)}`);
  }
  const canonical = await runSimWorldPackInProcess({
    world: 'supervisors',
    seed: ctx.seed,
    engine: ctx.engine,
    only: CANONICAL_ID,
    runDir: join(ctx.universeRoot, 'canonical-run'),
    packRoot: SIM_WORLD_PACK_ROOT,
    expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'),
    expectBaseFile: null,
  });
  const observed = canonical.rows.map(row => [row.scenario, row.actual, row.verdict]);
  ctx.recorder.event('canonical.proof', { engine: ctx.engine, observed });
  if (JSON.stringify(observed) !== JSON.stringify([[CANONICAL_ID, 'pass', 'pass']])) {
    return simWorldFailure(`Canonical proof ${CANONICAL_ID} failed: ${JSON.stringify(observed)}`);
  }

  // E1: FU-RECOVERY-5F7CCDDDA4BBF4959565-223 is placed again after its first capsule failed.
  const at = '2026-12-21T07:46:01.000Z';
  const base: Row = {
    id: GOAL_ID,
    version: '0.4.25',
    kind: 'implement',
    world: 'ops',
    priority: 'P0',
    title: 'RECOVERY loop failure 5F7CCDDDA4BBF4959565-223',
    done: 'Compare host verdicts only within identical train batches',
    route: 'goal',
    why: 'first capsule failed',
    status: 'failed',
    attempts: 0,
    at,
    triedHosts: ['worker-a'],
  };
  const goals: Record<string, Row> = {
    [GOAL_ID]: { ...base, files: ['src/kit/director-catch/live.ts'] } as Row,
  };
  applyGoalWrite(goals, {
    op: 'launch',
    id: GOAL_ID,
    at,
    row: { ...base, status: 'verified', why: 'retry' },
    retry: true,
    retryMax: 3,
    keepHosts: false,
  });
  const retry = goals[GOAL_ID] as Row & { files?: string[] };
  const retryFacts = {
    status: retry.status,
    attempts: retry.attempts,
    previous: retry.previousRepairs?.map(p => p.status),
  };
  ctx.recorder.event('conductor.retry', retryFacts);
  if (JSON.stringify(retryFacts) !== JSON.stringify({ status: 'verified', attempts: 1, previous: ['failed'] })) {
    return simWorldFailure(`Retry facts differ: ${JSON.stringify(retryFacts)}`);
  }

  const dir = join(ctx.universeRoot, 'conductor');
  mkdirSync(dir, { recursive: true });
  const g: GoalRow = { ...retry, route: 'goal', goal: base.done, status: 'verified' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [GOAL_ID]: g }, pregates: {}, batches: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));

  const sent: BatchGoalRow[] = [];
  const hosts: string[] = [];
  const ports = {
    hosts: () => (sent.length ? ['second'] : ['first']),
    preemptible: () => false,
    batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8 }),
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, _batch: string, batchGoals: readonly BatchGoalRow[]) => {
      hosts.push(host);
      sent.push(...batchGoals);
      return { ok: true, detail: 'started' };
    },
    readBatch: (host: string) => JSON.stringify({
      plan: { slots: { slots: 1 } },
      envelopes: [
        host === 'first'
          ? { id: GOAL_ID, state: 'failed', summary: 'ssh: connect to host first port 22: Connection refused' }
          : { id: GOAL_ID, state: 'done', summary: `CHILD_RESULT ${GOAL_ID} pr=49211 head=aaaaaaaaaaaa` },
      ],
    }),
    prView: (pr: number) => (pr === 49211 ? { state: 'OPEN', isDraft: false, head: 'a'.repeat(40), labels: [] } : null),
  } as unknown as ConductorPorts;

  const policy = loadFleetConductorPolicy();
  const d = {
    dir,
    now: new Date(at),
    ports,
    policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } },
    runId: ctx.scenarioId,
  };
  const first = nodePlace(d).outcome;
  nodeHarvest(d);
  nodeAutopsy(d);
  const second = nodePlace(d).outcome;
  const placed = readLedger(d).goals[GOAL_ID];
  const placement = { first, second, hosts, status: placed?.status };
  ctx.recorder.event('conductor.retry.placement', placement);
  if (JSON.stringify(placement) !== JSON.stringify({ first: 'placed', second: 'placed', hosts: ['first', 'second'], status: 'placed' })) {
    return simWorldFailure(`Placement facts differ: ${JSON.stringify(placement)}`);
  }

  // U1: The fleet conductor harvests FU-RECOVERY-5F7CCDDDA4BBF4959565-223 with its PR open.
  const openState = ports.prView(49211)?.state;
  const harvested = nodeHarvest(d);
  const final = readLedger(d);
  const harvestFacts = {
    openState,
    queued: harvested.queued,
    status: final.goals[GOAL_ID]?.status,
    pr: final.goals[GOAL_ID]?.pr,
  };
  ctx.recorder.event('conductor.harvest.open-pr', harvestFacts);
  if (JSON.stringify(harvestFacts) !== JSON.stringify({ openState: 'OPEN', queued: [49211], status: 'done', pr: 49211 })) {
    return simWorldFailure(`Harvest facts differ: ${JSON.stringify(harvestFacts)}`);
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-5F7CCDDDA4BBF4959565-223-PROOF',
  title: 'FU-RECOVERY-5F7CCDDDA4BBF4959565-223 (#49211): identical-batch host verdicts, retry placement, and open-PR harvest',
  run: proof,
}];
