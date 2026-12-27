import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { causeOf, loadCausePolicy } from '../../../kit/fleet-conductor/failure-causes.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, registerManualShipBatch, type BatchGoalRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as ownership } from './kpi-owners.js';

const id = 'FU-MAIN-B28B603C9A9C9FB89963';
const head = 'abcdef1234567890abcdef1234567890abcdef12';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `GOAL-${id}-PROOF`,
  title: 'Shipped detector ownership and recovery of the main test repair',
  async run(ctx) {
    const shipped = ownership.find(s => s.id === 'KPI-OWN-SHIPPED');
    assert.ok(shipped);
    assert.deepEqual(await shipped.run(ctx), { ok: true });

    assert.deepEqual(causeOf({ class: 'lost', reason: 'Error: git merge-base:' }, loadCausePolicy()), {
      cause: 'repository-incomplete', owner: 'GUARDIAN', action: 'Give the host a full repository; place the goal on another host',
    });

    const dir = join(ctx.universeRoot, 'conductor-proof');
    mkdirSync(dir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    let output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'Error: git merge-base:' }] });
    const launched: Array<{ host: string; rows: BatchGoalRow[] }> = [];
    const ports = {
      hosts: () => ['first-host', 'second-host'],
      preemptible: () => true,
      batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
      accountPin: () => ({ account: null, why: 'sim' }),
      failureFacts: () => new Map([[id, { status: 'new', line: 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-B28B603C9A9C9FB89963-PROOF.sim.test.ts', evidence: 'sim' }]]),
      openRepairs: () => [],
      findEvidence: () => ({ files: ['src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-B28B603C9A9C9FB89963-PROOF.sim.test.ts'] }),
      readBatch: () => output,
      launch: (host: string, _batch: string, rows: readonly BatchGoalRow[]) => { launched.push({ host, rows: [...rows] }); return { ok: true, detail: 'launched' }; },
      prView: () => ({ state: 'OPEN', isDraft: false, head, branch: 'fleet/fix', title: 'fleet: repair', base: 'main' }),
      scenePrFiles: () => ({ head, files: ['graphs/loop-agents/guardian/agent.yaml', 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-B28B603C9A9C9FB89963-PROOF.ts'] }),
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-24T04:00:00Z'), policy, ports, runId: 'proof' };
    assert.equal(registerManualShipBatch(d, { id: 'first', host: 'first-host', env: policy.ship.env, goals: [{ id, title: id }] }), true);
    nodeHarvest(d, undefined, new Set(['first']));
    assert.equal(readLedger(d).goals[id]?.status, 'autopsy');
    nodeAutopsy(d);
    assert.equal(readLedger(d).goals[id]?.status, 'verified');
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(launched.flatMap(call => call.rows).filter(row => row.id === id).length, 1);
    assert.equal(launched[0]?.host, 'second-host');
    nodePlace(d);
    assert.equal(launched.length, 1);
    const placed = readLedger(d).goals[id];
    assert.equal(placed?.status, 'placed');
    assert.ok(placed.batch);
    output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=123 head=${head}` }] });
    nodeHarvest(d, undefined, new Set([placed.batch]));
    const done = readLedger(d).goals[id];
    assert.equal(done?.pr, 123);
    assert.equal(done?.status, 'done');
    ctx.recorder.event('recovery-proof', { placed: placed.batch, pr: done.pr, status: done.status });
    return { ok: true };
  },
}];
