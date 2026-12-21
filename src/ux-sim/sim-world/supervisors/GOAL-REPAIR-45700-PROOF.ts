import type { SimWorldScenario } from '../types.js';
import { runLedgerProof } from './GOAL-SMALLFIX-1219-45700-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-45700-PROOF',
  title: 'Incomplete conductor placements keep the implement count and severity unknown',
  run: ctx => runLedgerProof(ctx, [
    ['missing-state', JSON.stringify({ goals: {}, batches: { b1: {} } })],
    ['missing-host', JSON.stringify({ goals: {}, batches: { b1: { state: 'placed', executionPath: 'mission', missionId: 'm' } } })],
    ['missing-id', JSON.stringify({ goals: {}, batches: { b1: { state: 'placed', executionPath: 'mission', host: 'host-a' } } })],
  ]),
}];
