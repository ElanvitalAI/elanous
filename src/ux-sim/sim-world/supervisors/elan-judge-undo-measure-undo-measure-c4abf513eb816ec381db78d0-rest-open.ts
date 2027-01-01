import { join } from 'node:path';
import { undoRowRound } from '../../../kit/requirement-judge/undo-row-review.js';
import { rowTextHash, writeUndoStore } from '../../../kit/undo-records/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-C4ABF513EB816EC381DB78D0-REST-OPEN',
  title: 'Missing undo measurement remains unproven',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'undo-state');
    const text = 'A synthetic row with no measured undo';
    const scene = 'supervisors/synthetic-undo';
    writeUndoStore(root, [{ cell: 'SIMULATED', row: 'C1', textHash: rowTextHash(text), scene,
      parts: [{ text: 'synthetic part' }], at: '2026-01-01T00:00:00Z' }], []);
    const round = undoRowRound(root, ctx.universeRoot, 'HEAD');
    const passed = new Set<string>();
    if (round.error || round.count !== 0 || round('SIMULATED', 'C1', text, scene, passed) !== undefined ||
        round.evidence('SIMULATED', 'C1', text, scene, passed) !== undefined ||
        round.missingScene('SIMULATED', 'C1', passed) !== scene || !round.receiptPartsIntact('SIMULATED', 'C1')) {
      return simWorldFailure('unmeasured synthetic undo was misclassified', 'unmeasured synthetic undo was misclassified');
    }
    ctx.recorder.event('unmeasured-undo-not-proven', { missingScene: scene });
    // The synthetic check cannot establish the target ledger's actual missing rows or their measurements.
    return simWorldFailure('target undo rows not measured', 'target undo rows not measured');
  },
}];
