// TC-MAIL-403039 (#43663) — a fenced worker whose lease view names no holder (lease record unreachable) still registers a split's
// sub-cells on the board: the ledger route falls back to the one HQ the world facts name, forwards `--contract -` on stdin, and
// both sub-cell capsules launch. REAL path: liveFleetDecomposePorts (register port) ⊕ decideFence ⊕ resolveFacts/hqHosts.
// LAND-REPAIR-43663: the scene's first half (TC intake retaining the LAND-GRAPH mail as a fleet goal) is dropped — main now routes
// LAND-GRAPH merge-conflict mail to the TRAIN-MANAGER lane on purpose (coordinator-mail lanes), so that premise no longer holds.
import { registerOffHqScene } from '../worker/fleet-decompose.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-403039', title: 'A fenced worker with no lease holder routes split registration to the one HQ in world facts',
  async run(ctx) { return registerOffHqScene(ctx); },
}];
