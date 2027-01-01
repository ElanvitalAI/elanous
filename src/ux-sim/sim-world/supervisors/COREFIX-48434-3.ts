import assert from 'node:assert/strict';
import { join } from 'node:path';
import { nodeAutopsy, nodeCards, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48434-3', title: 'A missing retry receipt cannot inherit the previous failure owner',
  async run(ctx) {
    const id = 'COREFIX-48434-3';
    let answer = '';
    const recipients: string[] = [];
    const r = rig(join(ctx.universeRoot, 'conductor'), id, () => false, {
      readBatch: () => answer,
      mail: (key, _from, to) => { if (key.startsWith('fleet-card:')) recipients.push(to); return true; },
    });
    r.hosts = ['fixture-one'];
    const d = r.d(new Date('2026-12-23T00:00:00Z'));
    nodePlace(d);
    assert.equal(r.launches.length, 1, JSON.stringify(readLedger(d).goals[id]));
    answer = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'No space left on device', stage: 'S2', reason: 'host/disk', owner: 'GUARDIAN' }] });
    nodeHarvest(d);
    assert.equal(readLedger(d).goals[id]?.reason, 'host/disk');
    nodeAutopsy(d);
    r.hosts = ['fixture-two'];
    nodePlace(d);
    assert.equal(r.launches.length, 2, 'retry must actually launch: ' + JSON.stringify(readLedger(d).goals[id]));
    answer = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [] });
    nodeHarvest(d);
    const row = readLedger(d).goals[id]!;
    assert.equal(row.summary, 'batch finished without an envelope for this goal');
    assert.deepEqual([row.stage, row.reason, row.owner], [undefined, undefined, undefined], JSON.stringify(row));
    const last = { ...d, policy: { ...d.policy, placement: { ...d.policy.placement, retryMax: 0 }, infraFailure: { ...d.policy.infraFailure, requeueMax: 0 } } };   // no free try left either: a body without an answer is placed again without counting
    nodeAutopsy(last);
    // Nobody can name the cause: the goal waits for another server, and when that time is over and there is none, it is given to a person.
    const late = { ...last, now: new Date(+d.now + d.policy.autopsy.causeUnnamedRetryHours * 3_600_000) };
    nodeAutopsy(late);
    nodeCards(late);
    assert.deepEqual(recipients, [d.policy.cards.to], JSON.stringify({ recipients, row: readLedger(d).goals[id] }));
    return { ok: true };
  },
}];
