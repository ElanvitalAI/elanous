import assert from 'node:assert/strict';
import { appendSpotLaunchRequest, consumeSpotLaunchRequests, readSpotLaunchRequests } from '../../../kit/res-organs/world-rows-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios = [{
  id: 'GOAL-SPOT-LAUNCH-ONE-DOOR-PROOF',
  title: 'KPI capacity and fleet conductor requests converge at the spot graph door',
  async run({ universeRoot: root }) {
    const resRoot = root + '/res';
    const at = new Date('2027-01-01T12:00:00Z');
    const until = new Date(+at + 30 * 60_000).toISOString();
    const row = (id: string, source: string, extra: number) => ({ id, at: at.toISOString(), source, extra, why: `${source} needs spot room`, until });

    // U1: two independent capacity doors write rows in the same minute.
    appendSpotLaunchRequest(resRoot, row('kpi:12:00', 'kpi-capacity', 1));
    appendSpotLaunchRequest(resRoot, row('fleet:12:00', 'fleet-conductor', 2));
    assert.equal(readSpotLaunchRequests(resRoot, at).length, 2);

    // E1/C1: only the spot graph consumes the rows, picks one decision, and
    // marks all competing asks consumed so no second VM can be launched.
    const decision = consumeSpotLaunchRequests(resRoot, at);
    assert.equal(decision?.id, 'fleet:12:00');
    assert.equal(decision?.extra, 2);
    assert.equal(readSpotLaunchRequests(resRoot, at).length, 0);
    assert.equal(consumeSpotLaunchRequests(resRoot, at), null);
    return { ok: true, decision: { id: decision!.id, extra: decision!.extra }, launchDoor: 'guardian-spot-workers' };
  },
}] satisfies readonly SimWorldScenario[];
