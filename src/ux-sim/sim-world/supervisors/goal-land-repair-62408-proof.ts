import { resolve } from 'node:path';
import { loadSimWorldPack } from '../pack-loader.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { simWorldScenarios as registeredProofs } from './goal-main-types-2f88f764e63a-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62408-PROOF',
  title: 'The repaired registration runs the landing verdict proof',
  async run(ctx) {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const row = loadSimWorldPack('supervisors', packRoot).scenarios.find(scene => scene.id === 'GOAL-MAIN-TYPES-2F88F764E63A-PROOF');
    if (row?.module !== 'src/ux-sim/sim-world/supervisors/goal-main-types-2f88f764e63a-proof.ts') return simWorldFailure('Landing verdict proof registration is missing or points elsewhere');
    const table = readSimWorldExpectTable(resolve(packRoot, 'expect/supervisors/goal-main-types-2f88f764e63a-proof.json'));
    if (table.entries['supervisors/GOAL-MAIN-TYPES-2F88F764E63A-PROOF']?.expect !== 'green') return simWorldFailure('Landing verdict proof expectation is not green');
    const proof = registeredProofs.find(scene => scene.id === 'GOAL-MAIN-TYPES-2F88F764E63A-PROOF');
    if (!proof) return simWorldFailure('Registered landing verdict proof is missing');
    return proof.run(ctx);
  },
}];
