// PRODUCT-PROMISE-FC5FB616-22542-1-C2 — Verify C2 post-install cache retention and safety guarantees.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldScenarios as guardianLeavesN } from '../guardian/promise-kept-install-leaves-n.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PRODUCT-PROMISE-FC5FB616-22542-1-C2',
    title: 'Verify C2 post-install cache retention and safety guarantees',
    async run(ctx) {
      const guardianResult = await guardianLeavesN[0]!.run(ctx);
      if (!guardianResult.ok) return guardianResult;

      // Verify guardian/PROMISE-KEPT-INSTALL-LEAVES-N is registered in pack and expect manifest.
      const packYaml = readFileSync(resolve('src/ux-sim/worlds/packs/guardian/promise-kept-install-leaves-n.yaml'), 'utf8');
      if (!packYaml.includes('id: PROMISE-KEPT-INSTALL-LEAVES-N')) {
        return simWorldFailure('guardian/PROMISE-KEPT-INSTALL-LEAVES-N missing from pack', packYaml);
      }
      const guardianExpect = JSON.parse(readFileSync(resolve('src/ux-sim/worlds/expect/guardian/promise-kept-install-leaves-n.json'), 'utf8'));
      if (guardianExpect?.entries?.['guardian/PROMISE-KEPT-INSTALL-LEAVES-N']?.expect !== 'green') {
        return simWorldFailure('guardian/PROMISE-KEPT-INSTALL-LEAVES-N not registered green', JSON.stringify(guardianExpect));
      }

      // E1: What PRODUCT-PROMISE-FC5FB616-22542-1 has on main (#66057) stays intact and green.
      const priorGuardian = JSON.parse(readFileSync(resolve('src/ux-sim/worlds/expect/guardian/install-leaves-no-old-copies.json'), 'utf8'));
      if (priorGuardian?.entries?.['guardian/PROMISE-KEPT-INSTALL-LEAVES-NO-OLD-COPIES']?.expect !== 'green') {
        return simWorldFailure('existing guardian/PROMISE-KEPT-INSTALL-LEAVES-NO-OLD-COPIES altered', JSON.stringify(priorGuardian));
      }
      const priorProof = JSON.parse(readFileSync(resolve('src/ux-sim/worlds/expect/supervisors/goal-product-promise-fc5fb616-22542-1-proof.json'), 'utf8'));
      if (priorProof?.entries?.['supervisors/GOAL-PRODUCT-PROMISE-FC5FB616-22542-1-PROOF']?.expect !== 'green') {
        return simWorldFailure('existing supervisors/GOAL-PRODUCT-PROMISE-FC5FB616-22542-1-PROOF altered', JSON.stringify(priorProof));
      }

      ctx.recorder.event('product-promise-fc5fb616-22542-1-c2', {
        guardianRegistered: true,
        existingPinned: true,
      });
      return { ok: true };
    },
  },
];
