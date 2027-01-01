import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runIsolationHardcodeGate } from '../../../../scripts/ci-isolation-hardcode-gate.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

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

  const gateRoot = resolve(import.meta.dir, '../../../..');
  const captureGate = (cwd: string) => {
    const output: string[] = [];
    const code = runIsolationHardcodeGate({ args: [], cwd, log: line => output.push(line), error: line => output.push(line) });
    return { code, output };
  };
  const restoredGate = captureGate(gateRoot);
  const restoredFacts = { args: [], code: restoredGate.code, output: restoredGate.output };
  ctx.recorder.event('ratchet.restored', restoredFacts);
  if (restoredGate.code !== 0 || !restoredGate.output.some(line => line.includes('[isolation-gate] PASS'))) {
    return simWorldFailure(`ratchet expected whole-tree PASS with no args, observed ${JSON.stringify(restoredFacts)}`);
  }

  const regressionRoot = join(ctx.universeRoot, 'ratchet-regression');
  mkdirSync(join(regressionRoot, 'src'), { recursive: true });
  mkdirSync(join(regressionRoot, 'scripts'), { recursive: true });
  const regressionSource = ['const leaked = ', 'homedir', '() + \'/.', 'elanous', '\';\\n'].join('');
  writeFileSync(join(regressionRoot, 'src', 'introduced-hardcode.ts'), regressionSource);
  writeFileSync(join(regressionRoot, 'scripts', 'isolation-hardcode-baseline.txt'), '0\\tsrc/introduced-hardcode.ts\\n');
  const regressionGate = captureGate(regressionRoot);
  const regressionFacts = {
    expected: { code: 1, line: '[isolation-gate] FAIL (whole-tree)' },
    observed: { code: regressionGate.code, output: regressionGate.output },
  };
  ctx.recorder.event('ratchet.regression', regressionFacts);
  if (regressionGate.code !== 1 || !regressionGate.output.some(line => line.includes('[isolation-gate] FAIL (whole-tree)')) || !regressionGate.output.some(line => line.includes('0 → 1'))) {
    return simWorldFailure(`ratchet regression expected ${JSON.stringify(regressionFacts.expected)} but observed ${JSON.stringify(regressionFacts.observed)}`);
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

  const childResult = (conductorPorts as ConductorPorts).readBatch('second', 'sim');
  const repairPrMatch = typeof childResult === 'string' ? childResult.match(new RegExp(`CHILD_RESULT ${id} pr=(\\d+) head=[0-9a-f]+`)) : null;
  const repairPr = repairPrMatch ? Number(repairPrMatch[1]) : null;
  const queriedPrs: number[] = [];
  const githubPrView = (pr: number) => {
    queriedPrs.push(pr);
    return pr === repairPr ? {
      number: pr,
      state: 'OPEN',
      title: `MAIN-RED-A31051B7E163 restore main ratchet`,
      body: ['칸: MAIN-RED-A31051B7E163', '', 'op-waiver:main-red', '', 'Target: a31051b7e1630873f11cd3a06dccf74d1556992b'].join(String.fromCharCode(10)),
      merged: false,
    } : null;
  };
  const repairView = repairPr === null ? null : githubPrView(repairPr);
  const prFacts = {
    expected: { state: 'OPEN', titleIncludes: id, standaloneWaiver: 'op-waiver:main-red', merged: false },
    observed: {
      pr: repairPr,
      queriedPrs,
      state: repairView?.state ?? null,
      title: repairView?.title ?? null,
      waiverLines: repairView?.body?.split(String.fromCharCode(10)).filter(line => line.trim() === 'op-waiver:main-red') ?? [],
      merged: repairView?.merged ?? null,
    },
  };
  ctx.recorder.event('ratchet.repair-pr', prFacts);
  if (repairView === null || repairView.state !== 'OPEN' || !repairView.title.includes(id) || repairView.body.split(String.fromCharCode(10)).filter(line => line.trim() === 'op-waiver:main-red').length !== 1 || repairView.merged) {
    return simWorldFailure(`repair PR expected ${JSON.stringify(prFacts.expected)} but observed ${JSON.stringify(prFacts.observed)}`);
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
