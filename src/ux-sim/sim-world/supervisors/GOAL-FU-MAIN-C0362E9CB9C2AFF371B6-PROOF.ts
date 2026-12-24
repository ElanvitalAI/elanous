import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cell = 'FU-MAIN-C0362E9CB9C2AFF371B6';
const file = 'src/task-agent/card-evidence.test.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-C0362E9CB9C2AFF371B6-PROOF',
  title: 'Card evidence test repair, pinned retry, and simulated open PR harvest',
  async run(ctx) {
    // Simkit may itself be inside ~/.elanous, where the test write guard correctly refuses ledger writes.
    // Resolve the OS temp root without inheriting that nested TMPDIR, then confine the child to its own directory.
    const previousTmp = process.env.TMPDIR;
    let systemTmp: string;
    try { delete process.env.TMPDIR; systemTmp = tmpdir(); }
    finally { if (previousTmp !== undefined) process.env.TMPDIR = previousTmp; }
    const childRoot = mkdtempSync(join(systemTmp, 'card-evidence-proof-'));
    const [command, ...args] = sceneChildTestCommand([file]);
    let test: ReturnType<typeof spawnSync>;
    try {
      test = spawnSync(command!, args, { cwd: repo, encoding: 'utf8', timeout: 120_000,
        env: { ...sceneChildTestEnv(), NODE_ENV: process.env.NODE_ENV, TMPDIR: childRoot, ELANOUS_STATE_DIR: childRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    } finally { rmSync(childRoot, { recursive: true, force: true }); }
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    const counts = /(?:^|\n)\s*(\d+) pass\s*\n\s*(\d+) fail\b/.exec(output);
    if (test.status !== 0 || !counts || Number(counts[1]) < 1 || counts[2] !== '0')
      return simWorldFailure('card evidence test did not pass', output.slice(-4000));
    ctx.recorder.event('recovery.test', { file, pass: Number(counts[1]), fail: Number(counts[2]) });

    const dir = join(ctx.universeRoot, 'state', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: { id: cell, version: '0.4.26', kind: 'implement', world: 'ops', priority: 'P0', title: cell, done: 'repair card evidence test', route: 'goal', why: 'retry', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: 'Repair card evidence test', files: [file] } }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    let result = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'failed', summary: 'git worktree add failed — error: cannot update ref' }] });
    const launches: { batch: string; rows: readonly BatchGoalRow[] }[] = [];
    const ports = { hosts: () => ['worker-a', 'worker-b'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, batch: string, rows: readonly BatchGoalRow[]) => { launches.push({ batch, rows }); return { ok: true, detail: 'started' }; },
      readBatch: () => result, prView: () => ({ state: 'OPEN', isDraft: true, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
    } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const d = { dir, now, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } }, ports, runId: 'recovery-proof' };
    if (nodePlace(d).outcome !== 'placed' || launches[0]?.rows[0]?.files?.[0] !== file) return simWorldFailure('first placement not pinned');
    nodeHarvest(d, undefined, new Set([launches[0]!.batch]));
    if (readLedger(d).goals[cell]?.status !== 'autopsy') return simWorldFailure('failed capsule not harvested');
    nodeAutopsy(d);
    if (readLedger(d).goals[cell]?.status !== 'verified') return simWorldFailure('failed capsule not retryable');
    if (nodePlace(d).outcome !== 'placed' || launches.length !== 2 || launches[1]?.rows[0]?.files?.[0] !== file || launches[0]?.batch === launches[1]?.batch)
      return simWorldFailure('retry not pinned', JSON.stringify(launches));
    ctx.recorder.event('recovery.retry', { launches: launches.length, files: launches.map(l => l.rows[0]?.files) });
    // The PR is simulated, not an assertion that a real PR was published.
    result = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'done', summary: `CHILD_RESULT ${cell} pr=49232 head=aaaaaaaaaaaa` }] });
    nodeHarvest(d, undefined, new Set([launches[1]!.batch]));
    const ledger = readLedger(d);
    const harvest = { status: ledger.goals[cell]?.status, pr: ledger.goals[cell]?.pr, pregate: ledger.pregates['49232']?.state };
    ctx.recorder.event('recovery.harvest', harvest);
    if (JSON.stringify(harvest) !== JSON.stringify({ status: 'done', pr: 49232, pregate: 'queued' })) return simWorldFailure('simulated open PR not harvested', JSON.stringify(harvest));
    return { ok: true };
  },
}];
