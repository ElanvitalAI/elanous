// GOAL-LAND-REPAIR-47798-PROOF — the landing contract scene of PR #47798 (OP-ORGAN-ORDER-ORPHAN-ADDRESS): recoverOrders
// advances past 50 unacknowledged copies to forward orders 51..100 without premature ack or duplicates. Runs the cell scene itself.
import { simWorldScenarios as cell } from '../ops/op-organ-order-orphan-address.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47798-PROOF',
  title: 'PR #47798: recoverOrders delivers orders beyond the 50th while the first 50 copies stay unacknowledged (runs OP-ORGAN-ORDER-ORPHAN-ADDRESS)',
  run: ctx => cell[0]!.run(ctx),
}];
