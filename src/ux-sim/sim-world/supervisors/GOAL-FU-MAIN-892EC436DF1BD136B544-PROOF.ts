import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cell = 'FU-MAIN-892EC436DF1BD136B544';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-892EC436DF1BD136B544-PROOF',
  title: 'Readiness recovery test and pinned retry harvest',
  async run(ctx) {
    const test = spawnSync(process.execPath, ['test', 'src/kit/host-readiness/gap-loop.test.ts'], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' } });
    const outputTest = (test.stdout ?? '') + (test.stderr ?? '');
    if (test.error || test.status !== 0 || !/\b[1-9]\d* pass\b/.test(outputTest) || !/\b0 fail\b/.test(outputTest) || !outputTest.includes('(pass) local gate host satisfies B-PREGATE via root_disk without repeating data_disk gap; fixed VM still requires data_disk')) return simWorldFailure('readiness test did not pass', outputTest);
    ctx.recorder.event('recovery.test', { status: test.status });
    const now = Date.parse('2026-12-23T12:00:00Z');
    const dir = join(ctx.universeRoot, 'state', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const at = new Date(now).toISOString();
    const files = ['src/kit/host-readiness/gap-loop.test.ts'];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: { id: cell, version: '0.4.26', kind: 'implement', world: 'ops', priority: 'P0', title: cell, done: 'resolve readiness test', route: 'goal', why: 'retry', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Resolve readiness test', files } }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    let output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'failed', summary: 'git worktree add failed — error: cannot update ref' }] });
    const launches: { batch: string; rows: readonly BatchGoalRow[] }[] = [];
    const ports = { hosts: () => ['worker-a', 'worker-b'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, batch: string, rows: readonly BatchGoalRow[]) => { launches.push({ batch, rows }); return { ok: true, detail: 'started' }; },
      readBatch: () => output, prView: () => ({ state: 'OPEN', isDraft: true, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
    } as unknown as ConductorPorts;
    const conductorPolicy = loadFleetConductorPolicy();
    const d = { dir, now: new Date(now), policy: { ...conductorPolicy, yield: { ...conductorPolicy.yield, explorationShare: 0 } }, ports, runId: 'recovery-proof' };
    if (nodePlace(d).outcome !== 'placed' || launches[0]?.rows[0]?.files?.[0] !== 'src/kit/host-readiness/gap-loop.test.ts') return simWorldFailure('first pinned placement failed');
    nodeHarvest(d, undefined, new Set([launches[0]!.batch]));
    if (readLedger(d).goals[cell]?.status !== 'autopsy') return simWorldFailure('failed capsule not harvested');
    nodeAutopsy(d);
    if (readLedger(d).goals[cell]?.status !== 'verified') return simWorldFailure('failed capsule not retryable');
    if (nodePlace(d).outcome !== 'placed' || launches.length !== 2 || launches[1]?.rows[0]?.files?.[0] !== 'src/kit/host-readiness/gap-loop.test.ts' || launches[0]?.batch === launches[1]?.batch)
      return simWorldFailure('retry not pinned', JSON.stringify(launches));
    ctx.recorder.event('recovery.retry', { launches: launches.length, files: launches.map(l => l.rows[0]?.files) });
    output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'done', summary: `CHILD_RESULT ${cell} pr=49232 head=aaaaaaaaaaaa` }] });
    nodeHarvest(d, undefined, new Set([launches[1]!.batch]));
    const after = readLedger(d);
    const harvest = { status: after.goals[cell]?.status, pr: after.goals[cell]?.pr, pregate: after.pregates['49232']?.state };
    ctx.recorder.event('recovery.harvest', harvest);
    if (JSON.stringify(harvest) !== JSON.stringify({ status: 'done', pr: 49232, pregate: 'queued' })) return simWorldFailure('open PR not harvested', JSON.stringify(harvest));
    return { ok: true };
  },
}];
