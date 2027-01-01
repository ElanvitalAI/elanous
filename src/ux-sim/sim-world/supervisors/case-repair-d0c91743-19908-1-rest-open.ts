// Gate-only retries leave a named environment deficit and preserve work for harvest.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { causeOf, loadCausePolicy, nameFailures } from '../../../kit/fleet-conductor/failure-causes.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import { classifyGateEnvDeficit } from '../../../self-implement/gate-env-retry.js';
import type { SimWorldScenario } from '../types.js';

const reason = 'gate failed on an environment deficit (network-timeout) after gate-only retries; env-deficit, harvestable — implementation kept without rework';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-D0C91743-19908-1-REST-OPEN',
  title: 'Gate network deficit keeps work for harvest',
  async run(ctx) {
    const policy = loadCausePolicy();
    const outcome: GoalOutcome = { goal: 'GATE', class: 'agent-fail', reason, wallMin: 1, peakRssMb: 1, body: 'child-harness' };
    const direct = causeOf(outcome, policy);
    ctx.recorder.event('direct', direct);
    assert.deepEqual(direct, { cause: 'gate-network-timeout', owner: 'GUARDIAN', action: 'Restore network access; keep the implementation for harvest without rework' });
    const named = nameFailures([outcome], policy);
    assert.equal(named.length, 1);
    assert.deepEqual({ cause: outcome.cause, owner: outcome.owner, action: outcome.action }, { cause: 'gate-network-timeout', owner: 'GUARDIAN', action: 'Restore network access; keep the implementation for harvest without rework' });
    assert.equal(nameFailures([outcome], policy).length, 0);
    assert.equal(causeOf({ class: 'agent-fail', reason: 'repair-diff-refused Error: files 7/60, outside target 4/3' }, policy).cause, 'repair-scope-limit');
    assert.equal(causeOf({ class: 'agent-fail', reason: 'unrelated network-timeout' }, policy).cause, 'unnamed');
    const fallbackPolicy = { ...policy, causes: policy.causes.filter(row => row.cause !== 'gate-environment-deficit') };
    for (const kind of ['test-result-unavailable', 'infrastructure-failure', 'git-lock', 'out-of-memory', 'unmeasured']) {
      const other = `gate failed on an environment deficit (${kind}) after gate-only retries; env-deficit, harvestable — implementation kept without rework`;
      // Main's generic deficit rule remains authoritative when it is present.
      const generic = policy.causes.find(row => row.cause === 'gate-environment-deficit');
      if (generic) assert.deepEqual(causeOf({ class: 'agent-fail', reason: other }, policy), { cause: 'gate-environment-deficit', owner: 'RUN-DOCTOR', action: 'Keep the implemented branch without rework and arrange another gate measurement; do not treat the gate as passed' });
      // The original fallback assertion also applies to older policy revisions without that rule.
      {
      const policy = fallbackPolicy;
      assert.deepEqual(causeOf({ class: 'agent-fail', reason: other }, policy), { cause: 'unnamed', owner: 'RUN-DOCTOR', action: 'Read the original answer, name the cause here, and give the goal back or close it' });
      }
    }
    assert.deepEqual(classifyGateEnvDeficit({ passed: false, log: 'ETIMEDOUT' }), { envDeficit: true, kind: 'network-timeout' });
    assert.deepEqual(classifyGateEnvDeficit({ passed: false, log: 'ETIMEDOUT', reflectGateFacts: { introduced: 1 } }), { envDeficit: false, reason: 'introduced' });
    assert.deepEqual(classifyGateEnvDeficit({ passed: false, log: 'ETIMEDOUT', reflectGateFacts: { childResponsibility: 'child' } }), { envDeficit: false, reason: 'child-responsible' });
    assert.deepEqual(classifyGateEnvDeficit({ passed: true, log: 'ETIMEDOUT' }), { envDeficit: false, reason: 'passed' });
    assert.equal(causeOf({ class: 'agent-fail', reason: `unrelated failure\nbody: ${reason}` }, policy).cause, 'unnamed');
    const done: GoalOutcome = { goal: 'DONE', class: 'commit', reason, wallMin: 1, peakRssMb: 1, body: 'child-harness' };
    assert.deepEqual(nameFailures([done], policy), []);
    assert.equal(done.cause, undefined);
    const dir = join(ctx.universeRoot, 'agents', 'fleet');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { GATE: { id: 'GATE', batch: 'b', status: 'placed', attempts: 0 } }, batches: { b: { id: 'b', goals: ['GATE'], executionPath: 'mission', state: 'placed', host: 'spot-1' } } }));
    const ports: Partial<ConductorPorts> = { hosts: () => ['spot-1'], proposalSnapshot: () => [], readMission: () => ({ status: 'failed', summary: reason }) };
    nodeHarvest({ dir, policy: loadFleetConductorPolicy(), runId: 'sim', now: new Date('2026-12-28T00:00:00Z'), ports: ports as ConductorPorts });
    const harvested = readLedger({ dir }).batches.b?.outcomes?.[0];
    ctx.recorder.event('harvest', harvested === undefined ? undefined : { ...harvested });
    assert.deepEqual({ cause: harvested?.cause, owner: harvested?.owner, action: harvested?.action }, { cause: 'gate-network-timeout', owner: 'GUARDIAN', action: 'Restore network access; keep the implementation for harvest without rework' });
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-64990-PROOF',
  title: 'Network deficit and the existing generic rule remain compatible',
  async run(ctx) {
    return simWorldScenarios[0]!.run(ctx);
  },
}];
