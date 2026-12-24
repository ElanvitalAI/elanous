import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios } from './fu-recovery-3d28209da3410241b151-867.js';

test('lost capsule reaches RUN-DOCTOR once and the pinned retry queues its open PR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-877-'));
  try {
    const lost = join(root, 'lost');
    mkdirSync(lost);
    const outcome = await simWorldScenarios[0]!.run({ universeRoot: lost, recorder: { event: () => {} } } as never);
    expect(outcome).toEqual({ ok: true });
    const dir = join(root, 'conductor');
    mkdirSync(dir);
    const cell = 'RECOVERY-877';
    const file = 'src/kit/immune/body-captains.ts';
    const at = '2026-12-23T12:00:00.000Z';
    const goal = {
      id: cell, version: '0.4.26', kind: 'implement', world: 'ops', priority: 'P0',
      title: cell, done: 'repair', route: 'goal', why: 'retry', status: 'verified',
      attempts: 0, // 출처: #49884 — fresh goal fixture
      at, triedHosts: [], goal: 'Repair', files: [file],
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    let batch = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'failed', summary: 'git worktree add failed — error: cannot update ref' }] });
    const launches: { batch: string; rows: readonly BatchGoalRow[] }[] = [];
    const ports = { hosts: () => ['worker-a', 'worker-b'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }), launch: (_host: string, id: string, rows: readonly BatchGoalRow[]) => { launches.push({ batch: id, rows }); return { ok: true, detail: 'started' }; }, readBatch: () => batch, prView: () => ({ state: 'OPEN', isDraft: true, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }) } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const deps = { dir, now: new Date(at), policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } }, ports, runId: 'recovery-877' };
    expect(nodePlace(deps).outcome).toBe('placed');
    nodeHarvest(deps, undefined, new Set([launches[0]!.batch]));
    expect(readLedger(deps).goals[cell]?.status).toBe('autopsy');
    nodeAutopsy(deps);
    expect(readLedger(deps).goals[cell]?.status).toBe('verified');
    expect(nodePlace(deps).outcome).toBe('placed');
    expect(launches).toHaveLength(2);
    expect(launches[1]!.batch).not.toBe(launches[0]!.batch);
    expect(launches[1]!.rows[0]!.files).toEqual(['src/kit/immune/body-captains.ts']);
    batch = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'done', summary: `CHILD_RESULT ${cell} pr=49232 head=aaaaaaaaaaaa` }] });
    nodeHarvest(deps, undefined, new Set([launches[1]!.batch]));
    const ledger = readLedger(deps);
    expect(ledger.goals[cell]?.status).toBe('done');
    expect(ledger.goals[cell]?.pr).toBe(49232);
    expect(ledger.pregates['49232']?.state).toBe('queued');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
