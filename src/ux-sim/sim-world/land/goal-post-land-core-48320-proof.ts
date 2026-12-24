// PR #52091 removed the fleet-wide canary and breaker holds rather than repairing those old state machines.
// Reuse their real refill/harvest scene: it exercises successful and failed receipts, a stale open breaker,
// a recovery goal with no new outcomes, and the ordinary half-failed window against fake hosts in this scene's universe.
import { simWorldScenarios as fleetScenarios } from '../fleet/no-fleet-wide-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-48320-PROOF',
  title: 'Harvest and recovery do not hold the fleet',
  async run(ctx) {
    const scene = fleetScenarios.find(s => s.id === 'NO-FLEET-WIDE-HOLD');
    if (!scene) return simWorldFailure('fleet hold regression scene is missing');
    return scene.run(ctx);
  },
}];
