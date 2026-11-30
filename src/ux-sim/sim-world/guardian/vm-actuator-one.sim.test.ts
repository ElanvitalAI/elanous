// VM-ACTUATOR-ONE sim scenes under bun test (seeds 1-5 x legacy/graph) + policy/reversion proofs.
// Expected values are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetGuardianDef } from '../../../guardian-agent/def.js';
import { loadVmActuatorPolicy, parseVmActuatorPolicy, vmActuatorPolicyPath } from '../../../res-graphs/vm-actuator-one.js';
import { seededRandom } from '../fed-org/model.js';
import type { SimWorldScenarioContext } from '../types.js';
import { vmActuatorOneScenarios } from './vm-actuator-one-scenes.js';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  resetGuardianDef();
});

describe('VM-ACTUATOR-ONE policy pack & sim scenes', () => {
  test('the scene list is literal and covers unified T-1h + all 3 required failure paths', () => {
    expect(vmActuatorOneScenarios.map((s) => s.id)).toEqual([
      'VM-ACTUATOR-ONE-T1H-UNIFIED',
      'VM-ACTUATOR-ONE-CONCURRENT',
      'VM-ACTUATOR-ONE-RESTART',
      'VM-ACTUATOR-ONE-WRITE-FAIL',
    ]);
  });

  test('graphs/policies/vm-actuator.yaml enforces single vm-auto authority, card/propose guardian, 0 res-burst-lease starts, and rejects malformed overrides', () => {
    const raw = readFileSync(vmActuatorPolicyPath(), 'utf8');
    const policy = loadVmActuatorPolicy();
    expect(policy.authority).toEqual({
      singleActuator: 'vm-auto',
      guardianLeaseActions: ['card', 'propose'],
      resBurstLeaseDirectActivations: 0,
    });
    expect(policy.thresholds).toEqual({
      leaseRequestHonored: true,
      queueWaitersMin: 3,
      sustainMin: 15,
      loadPerCpuMin: 1.2,
      burstGateWaitMin: 10,
      burstLandQueueMin: 6,
      preCutLeadMin: 60,
      idleStopMin: 30,
      lockStaleMin: 30,
    });
    expect(policy.realWork).toEqual({ required: true, requireDurableReceipt: true });
    expect(() => parseVmActuatorPolicy(raw.replace('single_actuator: vm-auto', 'single_actuator: guardian'))).toThrow('authority.single_actuator');
    expect(() => parseVmActuatorPolicy(raw.replace('res_burst_lease_direct_activations: 0', 'res_burst_lease_direct_activations: 1'))).toThrow('res_burst_lease_direct_activations');
    expect(() => parseVmActuatorPolicy(raw.replace('guardian_lease_actions: [card, propose]', 'guardian_lease_actions: [card, start]'))).toThrow('guardian_lease_actions');
  });

  test('VM-ACTUATOR-ONE-* · seeds 1-5 x legacy/graph green with replay determinism', async () => {
    const out: string[] = [];
    for (const scene of vmActuatorOneScenarios) {
      for (const engine of ['legacy', 'graph'] as const) {
        for (const seed of [1, 2, 3, 4, 5]) {
          const universeRoot = mkdtempSync(join(tmpdir(), `vm-actuator-one-${scene.id}-`));
          roots.push(universeRoot);
          const events: Array<{ kind: string; data: unknown }> = [];
          const ctx = {
            world: 'guardian',
            scenarioId: scene.id,
            seed,
            engine,
            universeRoot,
            recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
            random: seededRandom(seed * 2 + (engine === 'graph' ? 1 : 0)),
            device: () => { throw new Error('no external device'); },
          } as unknown as SimWorldScenarioContext;
          const r = await scene.run(ctx);
          out.push(`${scene.id} ${engine}/${seed} ${r.ok && events.length === 1 ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
        }
      }
    }
    expect(out).toEqual(
      ['VM-ACTUATOR-ONE-T1H-UNIFIED', 'VM-ACTUATOR-ONE-CONCURRENT', 'VM-ACTUATOR-ONE-RESTART', 'VM-ACTUATOR-ONE-WRITE-FAIL']
        .flatMap((id) => ['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${id} ${e}/${s} green`))),
    );
  }, 60_000); // Source: mirrors src/ux-sim/sim-world/guardian/scenarios.test.ts per-scenario bound.
});
