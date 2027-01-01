import { join } from 'node:path';
import { proveUndoShipment } from './goal-case-repair-b044d247-22348-1-proof.js';
import { simWorldScenarios as prScenarios } from './goal-case-repair-eae33201-23187-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66368-PROOF',
  title: 'Undo measurement shipping preserves main and PR behavior',
  async run(ctx) {
    try {
      await proveUndoShipment(join(ctx.universeRoot, 'main-proof'));
      return await prScenarios[0]!.run(ctx);
    } catch (error) {
      return simWorldFailure('Main undo shipment behavior failed', String(error));
    }
  },
}];
