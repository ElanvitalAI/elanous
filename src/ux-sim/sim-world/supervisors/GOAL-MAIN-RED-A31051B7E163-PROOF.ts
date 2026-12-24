import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

// This scene exercises retry and harvest only; it does not establish that a repair PR exists.
async function proof(ctx: SimWorldScenarioContext) {
  // E1 & U1: placed again after first capsule failed, then harvested with PR open.
  const at = '2026-12-23T11:48:35.000Z';
  const id = 'MAIN-RED-A31051B7E163';
  const base: Row = {
    id,
    version: '0.4.25',
    kind: 'implement',
    world: 'supervisors',
    priority: 'P0',
    title: 'MAIN-RED-A31051B7E163',
    done: 'Restore failing main ratchet',
    route: 'goal',
    why: 'first capsule failed',
    status: 'failed',
    attempts: 0,
    at,
    triedHosts: ['worker-a'],
  };
  const goals: Record<string, Row> = {
    [id]: { ...base, files: ['scripts/ci-isolation-hardcode-gate.test.ts'] } as Row,
  };
  applyGoalWrite(goals, { op: 'launch', id, at, row: { ...base, status: 'verified', why: 'retry' }, retry: true, retryMax: 3, keepHosts: false });
  const retry = goals[id] as Row & { files?: string[] };
  const retryFacts = { status: retry.status, attempts: retry.attempts, previous: retry.previousRepairs?.map(p => p.status) };
  ctx.recorder.event('conductor.retry', retryFacts);
  if (JSON.stringify(retryFacts) !== JSON.stringify({ status: 'verified', attempts: 1, previous: ['failed'] })) {
    return simWorldFailure(`retry facts differ: ${JSON.stringify(retryFacts)}`);
  }

  const dir = join(ctx.universeRoot, 'conductor');
  mkdirSync(dir, { recursive: true });
  const g: GoalRow = { ...retry, route: 'goal', goal: 'Restore failing main ratchet', status: 'verified' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: g }, pregates: {}, batches: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));

  const sent: BatchGoalRow[] = [];
  const hosts: string[] = [];
  const conductorPorts = {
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
      envelopes: [host === 'first'
        ? { id, state: 'failed', summary: 'ssh: connect to host first port 22: Connection refused' }
        : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=50915 head=aaaaaaaaaaaa` }],
    }),
    prView: (pr: number) => (pr === 50915 ? { state: 'OPEN', isDraft: false, head: 'a'.repeat(40), labels: [] } : null),
  } as unknown as ConductorPorts;

  const policy = loadFleetConductorPolicy();
  const d = { dir, now: new Date(at), ports: conductorPorts, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } }, runId: ctx.scenarioId };
  const first = nodePlace(d).outcome;
  nodeHarvest(d);
  nodeAutopsy(d);
  const second = nodePlace(d).outcome;
  const placed = readLedger(d).goals[id];
  const placement = { first, second, hosts, status: placed?.status };
  ctx.recorder.event('conductor.retry.placement', placement);
  if (JSON.stringify(placement) !== JSON.stringify({ first: 'placed', second: 'placed', hosts: ['first', 'second'], status: 'placed' })) {
    return simWorldFailure(`placement facts differ: ${JSON.stringify(placement)}`);
  }

  const openState = conductorPorts.prView(50915)?.state;
  const harvested = nodeHarvest(d);
  const final = readLedger(d);
  const facts = { openState, queued: harvested.queued, status: final.goals[id]?.status, pr: final.goals[id]?.pr };
  ctx.recorder.event('conductor.harvest.open-pr', facts);
  if (JSON.stringify(facts) !== JSON.stringify({ openState: 'OPEN', queued: [50915], status: 'done', pr: 50915 })) {
    return simWorldFailure(`harvest facts differ: ${JSON.stringify(facts)}`);
  }

  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-MAIN-RED-A31051B7E163-PROOF', title: 'Main-red retry and open PR harvest', run: proof },
];
