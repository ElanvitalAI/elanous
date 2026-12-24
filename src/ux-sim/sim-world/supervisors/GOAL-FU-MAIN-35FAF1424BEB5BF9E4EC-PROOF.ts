import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-35FAF1424BEB5BF9E4EC';
const scene = 'GOAL-FU-MAIN-35FAF1424BEB5BF9E4EC-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene, title: 'Main repair test and fleet retry with an open PR',
  async run(ctx) {
    // Exercise the actual test file, not a synthetic copy. A failed or empty run is never green.
    const repo = resolve(import.meta.dir, '../../../..');
    const names = ['fails visibly when restoring core.bare does not reproduce the original values', 'running every real historical alias explicitly executes its canonical tests'];
    for (const name of names) {
      const report = join(ctx.universeRoot, `test-${names.indexOf(name)}.xml`);
      const test = spawnSync('bun', ['test', 'scripts/test-deterministic.test.ts', '-t', name, '--reporter=junit', `--reporter-outfile=${report}`], { cwd: repo, env: { ...process.env, HOME: ctx.universeRoot }, encoding: 'utf8', timeout: 60_000 });
      const output = (test.stdout ?? '') + (test.stderr ?? '');
      const count = /\b([1-9]\d*) pass\b[\s\S]*?\b0 fail\b/.exec(output);
      let xml = ''; try { xml = readFileSync(report, 'utf8'); } catch { /* a missing receipt is not success */ }
      ctx.recorder.event('test.result', { name, status: test.status, pass: count?.[1] ?? null });
      if (test.error || test.status !== 0 || !count || !xml.includes(name)) return simWorldFailure(`focused test failed or incomplete: ${test.error ?? output.slice(-3000)}`);
    }

    const at = '2026-12-24T00:00:00.000Z';
    const base: Row = { id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0', title: id, done: 'Repair main test', route: 'goal', why: 'first capsule failed', status: 'failed', attempts: 0, at, triedHosts: ['worker-a'] };
    const goals: Record<string, Row> = { [id]: { ...base, files: ['scripts/test-deterministic.test.ts'] } as Row };
    applyGoalWrite(goals, { op: 'launch', id, at, row: { ...base, status: 'verified', why: 'retry' }, retry: true, retryMax: 3, keepHosts: false });
    const retry = goals[id]!;
    if (retry.status !== 'verified' || retry.attempts !== 1 || retry.previousRepairs?.[0]?.status !== 'failed') return simWorldFailure('failed attempt not preserved on retry');
    const dir = join(ctx.universeRoot, 'conductor'); mkdirSync(dir, { recursive: true });
    const g: GoalRow = { ...retry, route: 'goal', goal: 'Repair main test', status: 'verified' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: g }, pregates: {}, batches: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [], hosts: string[] = [];
    const ports = {
      hosts: () => sent.length ? ['second'] : ['first'], preemptible: () => false,
      batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8 }), accountPin: () => ({ account: null, why: 'sim' }),
      launch: (host: string, _batch: string, batch: readonly BatchGoalRow[]) => { hosts.push(host); sent.push(...batch); return { ok: true, detail: 'started' }; },
      readBatch: (host: string) => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first' ? { id, state: 'failed', summary: 'ssh: connect to host first port 22: Connection refused' } : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=50915 head=aaaaaaaaaaaa` }] }),
      prView: (pr: number) => pr === 50915 ? { state: 'OPEN', isDraft: false, head: 'a'.repeat(40), labels: [] } : null,
    } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const d = { dir, now: new Date(at), ports, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } }, runId: ctx.scenarioId };
    const first = nodePlace(d).outcome; nodeHarvest(d); nodeAutopsy(d); const second = nodePlace(d).outcome;
    const placed = readLedger(d).goals[id];
    const placement = { first, second, hosts, status: placed?.status };
    ctx.recorder.event('conductor.retry.placement', placement);
    if (JSON.stringify(placement) !== JSON.stringify({ first: 'placed', second: 'placed', hosts: ['first', 'second'], status: 'placed' })) return simWorldFailure(`placement differs: ${JSON.stringify(placement)}`);
    const openState = ports.prView(50915)?.state, harvested = nodeHarvest(d), final = readLedger(d);
    const facts = { openState, queued: harvested.queued, status: final.goals[id]?.status, pr: final.goals[id]?.pr };
    ctx.recorder.event('conductor.harvest.open-pr', facts);
    if (JSON.stringify(facts) !== JSON.stringify({ openState: 'OPEN', queued: [50915], status: 'done', pr: 50915 })) return simWorldFailure(`harvest differs: ${JSON.stringify(facts)}`);
    return { ok: true };
  },
}];
