import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, nodeAutopsy, readLedger, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as recovery } from '../ops/fu-recovery-f4b00a0f49d045828a12-21.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cell = 'FU-RECOVERY-F4B00A0F49D045828A12-21';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-F4B00A0F49D045828A12-21-PROOF',
  title: 'Outstanding judge evidence and harvest of a re-placed recovery item',
  async run(ctx) {
    const judge = await recovery[0]!.run(ctx);
    if (!judge.ok) return judge;
    const dir = join(ctx.universeRoot, 'state', 'fleet-conductor');
    const now = new Date('2026-12-23T12:00:00Z');
    const policy = loadFleetConductorPolicy();
    const pin = ['src/kit/review-loop/fleet.ts'];
    const at = now.toISOString();
    const { mkdirSync } = await import('node:fs'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: { id: cell, version: '0.4.26', kind: 'implement', world: 'ops', priority: 'P0', title: cell, done: 'repair judge shortage', route: 'goal', why: 'retry', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Repair judge shortage', files: pin } }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    let output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'failed', summary: 'git worktree add failed — error: cannot update ref' }] });
    const launches: { host: string; batch: string; rows: readonly BatchGoalRow[] }[] = [];
    const ports = { hosts: () => ['worker-a', 'worker-b'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      launch: (host: string, batch: string, rows: readonly BatchGoalRow[]) => { launches.push({ host, batch, rows }); return { ok: true, detail: 'started' }; },
      readBatch: () => output, prView: () => ({ state: 'OPEN', isDraft: true, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
    } as unknown as ConductorPorts;
    const d = { dir, now, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } }, ports, runId: 'recovery-proof' };
    if (nodePlace(d).outcome !== 'placed' || launches[0]?.rows[0]?.files?.[0] !== 'src/kit/review-loop/fleet.ts') return simWorldFailure('first pinned placement failed');
    nodeHarvest(d, undefined, new Set([launches[0]!.batch]));
    if (readLedger(d).goals[cell]?.status !== 'autopsy') return simWorldFailure('first capsule failure was not harvested');
    nodeAutopsy(d);
    if (readLedger(d).goals[cell]?.status !== 'verified') return simWorldFailure('failed capsule did not become retryable');
    if (nodePlace(d).outcome !== 'placed' || launches.length !== 2 || launches[1]?.rows[0]?.files?.[0] !== 'src/kit/review-loop/fleet.ts') return simWorldFailure('pinned retry was not placed', JSON.stringify(launches));
    output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'done', summary: `CHILD_RESULT ${cell} pr=49232 head=aaaaaaaaaaaa` }] });
    nodeHarvest(d, undefined, new Set([launches[1]!.batch]));
    const after = readLedger(d);
    ctx.recorder.event('recovery.harvest', { status: after.goals[cell]?.status, pr: after.goals[cell]?.pr, pregate: after.pregates['49232']?.state });
    if (after.goals[cell]?.status !== 'done' || after.goals[cell]?.pr !== 49232 || after.pregates['49232']?.state !== 'queued')
      return simWorldFailure('re-placed item was not harvested with its open PR', JSON.stringify(after.goals[cell]));
    return { ok: true };
  },
}];
