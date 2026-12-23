// The retry and harvest edges are testable on main. The source failure record was not supplied;
// this scene does not claim to identify or reproduce that unknown failure.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-6B654371B539EDFB64DB-202',
  title: 'Retry preserves file pin and harvests open PR',
  async run(ctx) {
    const id = 'FU-RECOVERY-6B654371B539EDFB64DB-202';
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-21T12:00:00Z');
    const goal: GoalRow = { id, version: '0.4.23', kind: 'implement', world: 'ops', priority: 'P0', title: id,
      done: 'Investigate the reported failure', route: 'goal', why: '', status: 'verified', attempts: 0,
      at: now.toISOString(), triedHosts: [], goal: 'Repair the failure', files: ['src/example.ts'] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0 } };
    const launches: Array<{ host: string; goals: readonly BatchGoalRow[] }> = [];
    let reply: string | null = null;
    const ports = {
      hosts: () => ['host-a', 'host-b'], accountPin: () => ({ account: null, why: 'fake device' }),
      launch: (host: string, _batch: string, goals: readonly BatchGoalRow[]) => { launches.push({ host, goals }); return { ok: true, detail: 'started' }; },
      readBatch: () => reply, prView: () => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40) }),
    } as unknown as ConductorPorts;
    const d = { dir, now, policy, ports, runId: 'sim' };
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.deepEqual(launches[0]?.goals[0]?.files, ['src/example.ts']);
    reply = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'No space left on device' }] });
    nodeHarvest(d);
    assert.equal(readLedger(d).goals[id]?.status, 'autopsy');
    nodeAutopsy(d);
    assert.equal(readLedger(d).goals[id]?.status, 'verified');
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(launches[1]?.host, 'host-b');
    assert.deepEqual(launches[1]?.goals[0]?.files, ['src/example.ts']);
    reply = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=12345 head=aaaaaaaaaaaa` }] });
    const result = nodeHarvest(d);
    ctx.recorder.event('retry-harvest', { launches, queued: result.queued });
    assert.deepEqual(result.queued, [12345]);
    // C1 cannot be proved until the failure-inbox line and evidence are supplied.
    return { ok: false, diff: 'Original failure record unavailable: root cause and regression cannot be established' };
  },
}];
