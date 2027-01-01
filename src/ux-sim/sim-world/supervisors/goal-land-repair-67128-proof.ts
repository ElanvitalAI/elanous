import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readSpotLaunchRequests, recordSeen, spotRequestRowsPath } from '../../../kit/res-organs/world-rows-live.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as spotScenes } from './GOAL-SPOT-LAUNCH-ONE-DOOR-PROOF.js';

export const simWorldScenarios = [{
  id: 'GOAL-LAND-REPAIR-67128-PROOF',
  title: 'Spot requests and existing guardian host records remain available',
  async run(ctx) {
    const result = await spotScenes[0]!.run(ctx);
    assert.deepEqual(result, { ok: true, decision: { id: 'fleet:12:00', extra: 2 }, launchDoor: 'guardian-spot-workers' });

    const state = join(ctx.universeRoot, 'state');
    assert.deepEqual(recordSeen(state, [{ host: 'worker-a', reachable: true }], '2027-01-01T12:00:00.000Z'), { 'worker-a': '2027-01-01T12:00:00.000Z' });
    assert.deepEqual(recordSeen(state, [{ host: 'worker-b', reachable: true }], '2027-01-01T12:01:00.000Z'), { 'worker-a': '2027-01-01T12:00:00.000Z', 'worker-b': '2027-01-01T12:01:00.000Z' });

    const res = join(ctx.universeRoot, 'invalid-res');
    const path = spotRequestRowsPath(res);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ v: 1, id: 'bad', source: 'test', at: '2027-01-01T12:00:00.000Z', until: '2027-01-01T13:00:00.000Z', why: 'missing extra' }));
    assert.deepEqual(readSpotLaunchRequests(res, new Date('2027-01-01T12:00:00.000Z')), []);
    return { ok: true };
  },
}] satisfies readonly SimWorldScenario[];
