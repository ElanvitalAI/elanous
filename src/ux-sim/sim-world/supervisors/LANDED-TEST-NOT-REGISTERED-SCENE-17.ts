// 칸: LANDED-TEST-NOT-REGISTERED-SCENE-17 · SCENE-AUTHOR-218A36F4492C7E60131F5708
// C1/U1: synthetic contract rows enter the real judge registry reader; the independent scene list is intentionally literal.
import assert from 'node:assert/strict';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { contractSceneGaps, loadCellDoorPolicy, sceneRegistry } from '../../../kit/cell-door/index.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = 'supervisors/LANDED-TEST-NOT-REGISTERED-SCENE-17';

const SCENE_REFS = [
  'supervisors/A-NAMED-BOUNDARY-IS-NEVER-EMPTIED',
  'supervisors/ACP-HAND-EXPIRED',
  'supervisors/ACP-HAND-GATEKEEPER',
  'supervisors/ACP-HAND-LOGIN',
  'supervisors/ACP-HAND-POOL-REROUTE',
  'supervisors/ACP-HAND-PROTOCOL',
  'supervisors/ACP-HAND-REFUSAL',
  'supervisors/ACP-HAND-SERVER-NOT-AUTH',
  'supervisors/ACP-HAND-TEXT-ONLY',
  'supervisors/ACP-HAND-TIMEOUT',
  'supervisors/ACP-HAND-TOKEN-CAP',
  'supervisors/ACP-HAND-TURN-CAP',
  'supervisors/ACP-HAND-UNAUTHORIZED',
  'supervisors/ACP-HAND-ZERO-TOOLS',
  'supervisors/ACTOR-EVENT-LOG-ONE',
  'supervisors/AFFECTED-TESTS-THROUGH-SCENES',
  SCENE,
] as const;

const CELL = 'SCENE-AUTHOR-218A36F4492C7E60131F5708';

function contract(): GoalContract {
  return {
    contract: 'goal-contract@1',
    goal: CELL,
    core: SCENE_REFS.map((ref, index) => ({
      id: `C${index + 1}`,
      claim: `${ref} is registered on main and green`,
      security4: 'none' as const,
      proof: { kind: 'sim' as const, ref, status: 'exists' as const },
    })),
    edges: [{
      id: 'E1',
      case: 'Removing this registered scene must make the contract red',
      expect: 'pinned',
      proof: { kind: 'sim', ref: SCENE, status: 'exists' },
    }],
    sim: { device: 'supervisors', status: 'exists' },
    universe: [{
      id: 'U1',
      universe: 'test',
      event: 'Inject the 17 contract refs at the real judge contract reader',
      proof: { kind: 'synthetic', ref: 'contract-scene-registry-events', status: 'exists' },
    }],
    proof_budget: { scenes_max: 17, seeds: 5 },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-TEST-NOT-REGISTERED-SCENE-17',
  title: 'judge contract reader validates 17 registered supervisor scenes',
  async run(ctx) {
    const policy = loadCellDoorPolicy();
    const registry = sceneRegistry(process.cwd(), policy);
    const fixture = contract();
    const registered = contractSceneGaps(fixture, registry, policy);
    ctx.recorder.event('contract-reader.registered', { refs: SCENE_REFS.length, gaps: registered.length });
    assert.equal(SCENE_REFS.length, 17);
    assert.deepEqual(registered, [], 'all 17 literal refs must be registered and green');

    // The policy must keep the green expectation check enabled; disabling it is a failed validation.
    assert.equal(policy.sceneExpectGreen, true, 'scene registry green check must not be disabled');
    ctx.recorder.event('contract-reader.check-required', { sceneExpectGreen: policy.sceneExpectGreen });

    const missing = new Map(registry);
    const removed = SCENE_REFS[8];
    missing.delete(removed);
    missing.delete(removed.split('/')[1]!);
    const failed = contractSceneGaps(fixture, missing, policy);
    ctx.recorder.event('contract-reader.removed-ref', { removed, gaps: failed.map(gap => gap.ref) });
    assert.deepEqual(failed, [{ ref: removed, why: 'unregistered' }]);
    return { ok: true };
  },
}];
