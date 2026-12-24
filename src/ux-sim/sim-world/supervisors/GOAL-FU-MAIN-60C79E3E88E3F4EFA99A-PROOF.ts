import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-60C79E3E88E3F4EFA99A';
const scene = `GOAL-${id}-PROOF`;
const file = 'src/self-implement/runtime-overlay-run-steps.test.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'Main test evidence and simulated recovery placement and open PR harvest',
  async run(ctx) {
    const run = spawnSync(process.execPath, ['test', file], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.signal || run.status !== 0 || !/^\s*[1-9]\d* pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return { ok: false, reason: 'C1: main test did not pass', diff: output.slice(-5000) + (run.error?.message ?? '') };
    }
    ctx.recorder.event('recovery.test', { file, output: output.slice(-1000) });

    const dir = join(ctx.universeRoot, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T11:45:00Z');
    const goal: GoalRow = {
      id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0',
      title: 'RECOVERY test failure 98450EA823D29B8EEC47-2486',
      done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
      route: 'goal', external: true, why: 'failure inbox', status: 'placed', host: 'first', batch: 'first',
      goal: 'Reproduce first.', contract: simCellContract(id), attempts: 0, at: now.toISOString(), triedHosts: ['first'], files: [file],
    };
    const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const pr = 12345, head = 'a'.repeat(40); // Simulated external PR, not a real PR.
    const unexpected = () => { throw Error('Unexpected external call'); };
    const ports: ConductorPorts = {
      boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
      pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
      brain: async () => 'Reproduce first.', hosts: () => ['second'], preemptible: () => false,
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
      readBatch: host => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [host === 'first'
        ? { id, state: 'failed', summary: 'capsule boundary: no envelope written — terminal aborted' }
        : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }] }),
      prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
    };
    const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
    nodeHarvest(d); nodeAutopsy(d);
    const failed = readLedger(d).goals[id];
    if (failed?.status !== 'verified' || failed.cls !== 'aborted' || failed.attempts !== 1) return { ok: false, reason: 'E1: first failure was not classified', diff: JSON.stringify(failed) };
    await nodeWrite(d); nodeVerify(d);
    const placed = nodePlace(d);
    if (placed.outcome !== 'placed' || readLedger(d).goals[id]?.host !== 'second' || sent.length !== 1 || sent[0]?.files?.[0] !== file) return { ok: false, reason: 'E1: replacement was not placed', diff: JSON.stringify({ placed, sent }) };
    ctx.recorder.event('recovery.replaced', { host: 'second', file });
    const harvest = nodeHarvest(d);
    const observed = readLedger(d).goals[id];
    if (!Array.isArray(harvest.queued) || !harvest.queued.includes(pr) || observed?.pr !== pr || observed.status !== 'done') return { ok: false, reason: 'U1: simulated open PR was not harvested', diff: JSON.stringify({ harvest, observed }) };
    ctx.recorder.event('recovery.harvest', { simulated: true, pr });
    return { ok: true };
  },
}];
