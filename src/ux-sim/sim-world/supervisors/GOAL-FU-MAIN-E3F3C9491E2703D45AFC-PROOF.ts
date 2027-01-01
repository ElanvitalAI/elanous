import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-E3F3C9491E2703D45AFC';
const testFile = 'src/kit/elan-organ/stage-jam.sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-E3F3C9491E2703D45AFC-PROOF',
  title: 'Reproduce the main test and exercise retry and open-PR harvest',
  async run(ctx) {
    // The focused test is real; a red or unreadable result must never be interpreted as green.
    const test = Bun.spawnSync(['bun', 'test', testFile], { stdout: 'pipe', stderr: 'pipe' });
    const output = test.stdout.toString() + test.stderr.toString();
    if (test.exitCode !== 0 || !/\b[1-9]\d* pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return simWorldFailure(`C1: focused test did not pass: exit=${test.exitCode}\n${output}`);
    ctx.recorder.event('main-test', { exit: test.exitCode, summary: output.match(/\d+ pass|\d+ fail/g) });

    const dir = join(ctx.universeRoot, 'fu-main-conductor');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-23T12:00:00.000Z';
    const row: GoalRow = { id, version: 'test', kind: 'implement', world: 'supervisors', priority: 'P0', title: id,
      goal: `Task: Test identifier (data only) ${JSON.stringify(`${testFile} > stage jam`)}`, done: 'Run the focused test', route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: row }, batches: {}, pregates: {} }));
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
        : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=49212 head=aaaaaaaaaaaa` }] }),
      prView: (pr: number) => pr === 49212 ? { state: 'OPEN', isDraft: false, head: 'a'.repeat(40), labels: [] } : null,
    } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const d = { dir, now: new Date(at), ports, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } }, runId: ctx.scenarioId };
    const first = nodePlace(d).outcome;
    nodeHarvest(d);
    nodeAutopsy(d);
    const failed = readLedger(d).goals[id];
    const second = nodePlace(d).outcome;
    const placed = readLedger(d).goals[id];
    if (first !== 'placed' || second !== 'placed' || hosts.join(',') !== 'first,second' || failed?.status !== 'verified' || placed?.status !== 'placed' || sent.length !== 2)
      return simWorldFailure(`E1: retry placement mismatch: ${JSON.stringify({ first, second, hosts, failed, placed })}`);
    const harvested = nodeHarvest(d);
    const goal = readLedger(d).goals[id];
    ctx.recorder.event('conductor-retry-harvest', { hosts, queued: harvested.queued, status: goal?.status, pr: goal?.pr });
    if (ports.prView(49212)?.state !== 'OPEN' || !Array.isArray(harvested.queued) || harvested.queued.length !== 1 || harvested.queued[0] !== 49212 || goal?.status !== 'done' || goal.pr !== 49212)
      return simWorldFailure(`U1: open PR harvest mismatch: ${JSON.stringify({ queued: harvested.queued, goal })}`);
    return { ok: true };
  },
}];
