import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cell = 'FU-MAIN-28290AA40901D36616AD';
const file = 'src/cli/doctor-cli.test.ts';
const name = 'catalog harness commands and readiness agree on missing rg and codex';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-28290AA40901D36616AD-PROOF',
  title: 'Recovery test passes and a pinned retry is harvested with an open PR',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const test = Bun.spawnSync(['bun', 'test', file, '-t', name], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
    const output = test.stdout.toString() + test.stderr.toString();
    if (test.exitCode !== 0 || !output.includes(`(pass) doctor CLI > ${name}`) || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) return simWorldFailure('named recovery test did not pass', output);
    ctx.recorder.event('recovery.test', { exitCode: test.exitCode, passed: 1, failed: 0 });

    const dir = join(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-23T12:00:00.000Z';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: { id: cell, version: '0.4.26', kind: 'implement', world: 'ops', priority: 'P0', title: cell, done: 'repair failed test', route: 'goal', why: 'retry', status: 'verified', attempts: 0, at, triedHosts: [], goal: `Task: Test identifier (data only) ${JSON.stringify(`${file} > ${name}`)}`, files: [file] } }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    let outputBatch = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'failed', summary: 'git worktree add failed — error: cannot update ref' }] });
    const launches: { batch: string; rows: readonly BatchGoalRow[] }[] = [];
    const ports = { hosts: () => ['worker-a', 'worker-b'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }), mail: () => false, openRepairs: () => [],
      launch: (_host: string, batch: string, rows: readonly BatchGoalRow[]) => { launches.push({ batch, rows }); return { ok: true, detail: 'started' }; },
      readBatch: () => outputBatch, prView: () => ({ state: 'OPEN', isDraft: true, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
    } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const d = { dir, now: new Date(at), policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } }, ports, runId: 'recovery-proof' };
    if (nodePlace(d).outcome !== 'placed' || launches[0]?.rows[0]?.files?.[0] !== file) return simWorldFailure('first pinned placement failed');
    nodeHarvest(d, undefined, new Set([launches[0]!.batch]));
    if (readLedger(d).goals[cell]?.status !== 'autopsy') return simWorldFailure('failed capsule not harvested');
    nodeAutopsy(d);
    if (readLedger(d).goals[cell]?.status !== 'verified') return simWorldFailure('failed capsule not retryable');
    if (nodePlace(d).outcome !== 'placed' || launches.length !== 2 || launches[1]?.rows[0]?.files?.[0] !== file || launches[0]?.batch === launches[1]?.batch) return simWorldFailure('retry not pinned', JSON.stringify(launches));
    ctx.recorder.event('recovery.retry', { launches: launches.length, files: launches.map(l => l.rows[0]?.files) });
    outputBatch = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'done', summary: `CHILD_RESULT ${cell} pr=49232 head=aaaaaaaaaaaa` }] });
    nodeHarvest(d, undefined, new Set([launches[1]!.batch]));
    const after = readLedger(d);
    const harvest = { status: after.goals[cell]?.status, pr: after.goals[cell]?.pr, pregate: after.pregates['49232']?.state };
    ctx.recorder.event('recovery.harvest', harvest);
    if (JSON.stringify(harvest) !== JSON.stringify({ status: 'done', pr: 49232, pregate: 'queued' })) return simWorldFailure('open PR not harvested', JSON.stringify(harvest));
    return { ok: true };
  },
}];
