import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSimWorldPack, runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios as desktop } from '../desktop/desktop-build-cause-tail.js';
import { simWorldScenarios as supervisor } from './DESKTOP-BUILD-CAUSE-TAIL.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

async function proof(ctx: SimWorldScenarioContext) {
  const rows = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.id === 'DESKTOP-BUILD-CAUSE-TAIL');
  ctx.recorder.event('desktop.pack.selection', { rows, alias: desktop === supervisor });
  if (JSON.stringify(rows) !== JSON.stringify([{ id: 'DESKTOP-BUILD-CAUSE-TAIL', module: 'src/ux-sim/sim-world/supervisors/DESKTOP-BUILD-CAUSE-TAIL.ts' }])) {
    return simWorldFailure(`desktop pack selected ${JSON.stringify(rows)} instead of the supervisor`);
  }
  if (desktop !== supervisor) return simWorldFailure('desktop alias is not the supervisor scenario array');

  let decoyRuns = 0;
  const mutable = desktop as SimWorldScenario[];
  const decoy: SimWorldScenario = { id: 'DECOY-ORDER-CHECK', title: 'Never selected', async run() { decoyRuns++; throw new Error('wrong first scenario selected'); } };
  mutable.unshift(decoy);
  try {
    const result = await runSimWorldPackInProcess({ world: 'desktop', seed: ctx.seed, engine: ctx.engine, only: 'DESKTOP-BUILD-CAUSE-TAIL',
      runDir: join(ctx.universeRoot, 'desktop-run'), packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null });
    const observed = result.rows.map(row => [row.scenario, row.actual, row.verdict]);
    ctx.recorder.event('desktop.pack.run', { engine: ctx.engine, decoyRuns, observed });
    if (decoyRuns !== 0 || JSON.stringify(observed) !== JSON.stringify([['DESKTOP-BUILD-CAUSE-TAIL', 'pass', 'pass']])) {
      return simWorldFailure(`desktop pack run: decoyRuns=${decoyRuns}, rows=${JSON.stringify(observed)}; expected 0 and one passing supervisor`);
    }
    const at = '2026-12-21T10:00:00.000Z';
    const id = 'CLEAR-FU-49212';
    const base: Row = { id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'Proof', done: 'Prove selection', route: 'goal', why: 'first capsule failed', status: 'failed', attempts: 0, at, triedHosts: ['worker-a'] };
    const goals: Record<string, Row> = { [id]: { ...base, files: ['src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49212-PROOF.ts'] } as Row };
    applyGoalWrite(goals, { op: 'launch', id, at, row: { ...base, status: 'verified', why: 'retry' }, retry: true, retryMax: 3, keepHosts: false });
    const retry = goals[id] as Row & { files?: string[] };
    const retryFacts = { status: retry.status, attempts: retry.attempts, files: retry.files, previous: retry.previousRepairs?.map(p => p.status) };
    ctx.recorder.event('conductor.retry', retryFacts);
    if (JSON.stringify(retryFacts) !== JSON.stringify({ status: 'verified', attempts: 1, files: ['src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49212-PROOF.ts'], previous: ['failed'] })) return simWorldFailure(`retry facts differ: ${JSON.stringify(retryFacts)}`);

    const dir = join(ctx.universeRoot, 'conductor'); mkdirSync(dir, { recursive: true });
    const g: GoalRow = { ...retry, route: 'goal', goal: 'Prove selection', status: 'verified' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: g }, pregates: {}, batches: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const hosts: string[] = [];
    const ports = {
      hosts: () => sent.length ? ['second'] : ['first'], preemptible: () => false,
      batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8 }),
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (host: string, _batch: string, goals: readonly BatchGoalRow[]) => { hosts.push(host); sent.push(...goals); return { ok: true, detail: 'started' }; },
      readBatch: (host: string) => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first'
        ? { id, state: 'failed', summary: 'ssh: connect to host first port 22: Connection refused' }
        : { id, state: 'done', summary: 'CHILD_RESULT CLEAR-FU-49212 pr=49212 head=aaaaaaaaaaaa' }] }),
      prView: (pr: number) => pr === 49212 ? { state: 'OPEN', isDraft: false, head: 'a'.repeat(40), labels: [] } : null,
    } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const d = { dir, now: new Date(at), ports, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } }, runId: ctx.scenarioId };
    const first = nodePlace(d).outcome;
    nodeHarvest(d);
    nodeAutopsy(d);
    const second = nodePlace(d).outcome;
    const placed = readLedger(d).goals[id];
    const placement = { first, second, hosts, status: placed?.status, files: sent[1]?.files };
    ctx.recorder.event('conductor.retry.placement', placement);
    if (JSON.stringify(placement) !== JSON.stringify({ first: 'placed', second: 'placed', hosts: ['first', 'second'], status: 'placed', files: ['src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49212-PROOF.ts'] })) return simWorldFailure(`placement facts differ: ${JSON.stringify(placement)}`);
    const openState = ports.prView(49212)?.state;
    const harvested = nodeHarvest(d);
    const final = readLedger(d);
    const facts = { openState, queued: harvested.queued, status: final.goals[id]?.status, pr: final.goals[id]?.pr };
    ctx.recorder.event('conductor.harvest.open-pr', facts);
    if (JSON.stringify(facts) !== JSON.stringify({ openState: 'OPEN', queued: [49212], status: 'done', pr: 49212 })) return simWorldFailure(`harvest facts differ: ${JSON.stringify(facts)}`);
    return { ok: true } as const;
  } finally {
    const index = mutable.indexOf(decoy);
    if (index !== -1) mutable.splice(index, 1);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-CLEAR-FU-49212-PROOF', title: 'Desktop pack selects the supervisor independent of order', run: proof },
  { id: 'SCENE-AUTHOR-97B2C9039929931846A9F53E', title: 'Desktop pack selects the supervisor independent of order', run: proof },
];
