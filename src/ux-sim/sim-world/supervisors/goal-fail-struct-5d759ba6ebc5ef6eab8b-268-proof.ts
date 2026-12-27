import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runMirrorRecoveryProof } from '../ops/promise-kept-fu-recovery-5d759ba6ebc5ef6eab8b-268.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-5D759BA6EBC5EF6EAB8B-268-PROOF',
  title: 'Invalid mirror: owner renewal repairs the failure; without renewal it stays red',
  async run(ctx) {
    const control = await runMirrorRecoveryProof({ ...ctx, universeRoot: join(ctx.universeRoot, 'control') }, false);
    assert.equal(control.ok, false, 'the injected failure must remain red without owner renewal');
    if (!control.ok) assert.equal(control.reason, 'mirror failure row remained open after renewal');
    const repaired = await runMirrorRecoveryProof({ ...ctx, universeRoot: join(ctx.universeRoot, 'repaired') }, true);
    assert.equal(repaired.ok, true, 'owner renewal and independent verification must clear the same failure');
    ctx.recorder.event('supervisors.mirror-recovery-proof', { control: 'red', repaired: 'green' });
    return repaired;
  },
}];
