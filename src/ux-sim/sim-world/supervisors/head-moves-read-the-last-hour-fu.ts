// The fleet's own scene drives its placement path and the real clash reader on a 10 MB ledger.
import assert from 'node:assert/strict';
import { simWorldScenarios as fleetScenes } from '../fleet/CLASH-LINE-IS-SEEN-BY-THE-FLEET.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAD-MOVES-READ-THE-LAST-HOUR-FU',
  title: 'The fleet reads the recent clash line within the time bound',
  async run(ctx) {
    const fleet = fleetScenes.find(scene => scene.id === 'CLASH-LINE-IS-SEEN-BY-THE-FLEET');
    assert.ok(fleet, 'the fleet scene must exist');
    const result = await fleet.run(ctx);
    assert.equal(result.ok, true, 'the fleet scene must succeed');
    return result;
  },
}];
