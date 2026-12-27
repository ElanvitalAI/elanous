// URGENT-IS-A-RULE-NOT-AN-ASK — an urgent goal gets its front place by DSP's rule, not because somebody asked the fleet's keeper (DISPATCH-LINE §8).
// Real: the door of `eln harness ask --substrate fleet --urgent` (submitAskFleet over the conductor's own fleet), the mark files, the DSP tick that
// reads them and writes the line, the conductor's nodePlace. Synthetic: the servers and the launch door.
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetLinePolicy, markUrgent, urgentGoalId, URGENT_DIR } from '../../../kit/dispatch/fleet-line.js';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { addGoalHold } from '../../../kit/fleet-conductor/graph-nodes.js';
import { submitAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import type { SimWorldScenario } from '../types.js';
import { at, many, scene, world } from './dsp-line.js';

type World = ReturnType<typeof world>;
const policy = (w: World) => loadFleetLinePolicy(join(import.meta.dir, '../../../..'), w.state);
/** `eln harness ask <goal> --substrate fleet --seat <seat> [--urgent <why>]`, as the command line calls it. Returns the goal's id in the fleet ledger. */
async function ask(w: World, run: string, seat: string, min: number, urgent?: string): Promise<string> {
  const fleet = conductorOverflowFleet({ dir: w.dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'ask' });
  const sent = await submitAskFleet({ fleet, runId: run, goal: `Do the work of ${run}\n`, host: 'host-1', why: 'explicit fleet', base: 'a'.repeat(40), seat, append: () => {},
    ...(urgent ? { urgent: { why: urgent, by: seat, dspDir: w.dsp, now: at(min) } } : {}) });
  assert.ok(sent.ok, JSON.stringify(sent));
  return urgentGoalId(run);
}
const marks = (w: World): string[] => existsSync(join(w.dsp, URGENT_DIR)) ? readdirSync(join(w.dsp, URGENT_DIR)).sort() : [];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('URGENT-IS-A-RULE', 'A goal its asker marks urgent stands in front by DSP\'s rule, before the P0 goals of the board, with nobody asking by hand', async (w) => {
    w.add(...many(w, 'SIM-SCENE', 'sim-scene', 3, 500), ...many(w, 'IMPL', 'implement', 3, 300, { priority: 'P1' }));
    const plain = await ask(w, 'run-plain', 'OP', 0);
    const urgent = await ask(w, 'run-urgent', 'OP', 0, 'the cut is at four');
    assert.deepEqual(marks(w).length, 1);
    await w.tick(1);
    // C1 DSP names it for the rule `urgent`, with who marked it and why
    assert.deepEqual(w.line().front.map(f => [f.id, f.rule, f.why]), [[urgent, 'urgent', 'OP: the cut is at four']]);
    // C2 it takes the next free seat: before the board's P0 goals and before the ask nobody marked
    const order = [...w.round(2), ...w.round(2), ...w.round(2)];
    assert.equal(order[0], urgent, order.join(' '));
    assert.ok(order.indexOf(plain) < 0 || order.indexOf(plain) > 0);
    // C3 it got its seat: the mark is over and the next line names nobody
    await w.tick(3);
    assert.deepEqual([marks(w), w.line().front.length], [[], 0]);
    return { order };
  }),
  scene('URGENT-MARKS-CHECKED', 'A mark from a seat that may not mark, more marks than the limit, an old mark and a mark for a goal on its way', async (w) => {
    const p = policy(w);
    w.add(...many(w, 'IMPL', 'implement', 12, 300, { priority: 'P1' }));
    // E1 a seat outside the policy marks: nothing in front, the mark is kept aside with the reason
    markUrgent(w.dsp, { id: 'IMPL-11', by: 'UX', why: 'mine first', at: at(0).toISOString() });
    await w.tick(1);
    assert.deepEqual([w.line().front.length, marks(w)], [0, ['IMPL-11.refused']]);
    assert.deepEqual(w.round(2), ['IMPL-0']);
    // E2 more urgent goals than urgent.max: max of them stand in front, oldest mark first; the next enters when one got its seat
    for (let i = 0; i < p.urgent.max + 2; i++) markUrgent(w.dsp, { id: `IMPL-${10 - i}`, by: 'DIRECTOR', why: `number ${i}`, at: at(3 + i * 0.01).toISOString() });
    await w.tick(4);
    assert.deepEqual(w.line().front.map(f => f.id), Array.from({ length: p.urgent.max }, (_, i) => `IMPL-${10 - i}`));
    assert.deepEqual(w.round(5), ['IMPL-10']);
    await w.tick(6);
    assert.deepEqual(w.line().front.map(f => f.id), Array.from({ length: p.urgent.max }, (_, i) => `IMPL-${9 - i}`));
    // E3 a mark for a goal the fleet does not hold yet (its ask is on the way) waits, and counts when the goal arrives
    markUrgent(w.dsp, { id: 'LATE-ARRIVAL', by: 'OP', why: 'on its way', at: at(2).toISOString() });   // older than the others: first in line once it is there
    await w.tick(7); w.round(8); await w.tick(9);
    assert.ok(marks(w).includes('LATE-ARRIVAL.json'), marks(w).join(' '));
    w.add(w.row('LATE-ARRIVAL', 'implement', 0, { priority: 'P1' }));
    // the goals already in front keep their places; it enters when one of them got its seat, and is placed before any goal nobody marked
    const seen: string[] = [];
    for (let i = 0; i < 8 && !seen.includes('LATE-ARRIVAL'); i++) { await w.tick(10 + i * 2); seen.push(...w.round(11 + i * 2)); }
    assert.ok(seen.includes('LATE-ARRIVAL'), seen.join(' '));
    assert.deepEqual(seen.filter(id => id !== 'LATE-ARRIVAL' && Number(id.replace('IMPL-', '')) < 5), [], `only marked goals went before it: ${seen.join(' ')}`);
    // E4 a mark older than urgent.ttl_min is over: the goal goes back to its own place
    await w.tick(p.urgent.ttlMin + 40);
    assert.deepEqual([marks(w).filter(f => f.endsWith('.json')), w.line().front.filter(f => f.rule === 'urgent').length], [[], 0]);
    return {};
  }),
  scene('URGENT-HOLDS-STAND', 'An urgent goal under a hold of a person is not placed, and marking twice changes nothing', async (w) => {
    w.add(...many(w, 'IMPL', 'implement', 3, 300, { priority: 'P1' }), w.row('HELD', 'implement', 1, { priority: 'P1' }));
    const held = addGoalHold({ dir: w.dir, now: at(0) }, { cell: 'HELD', why: 'a person reads it first', owner: 'DIRECTOR', release: { kind: 'at', at: at(600).toISOString() }, expiresAt: at(600).toISOString() });
    assert.ok(held.ok, JSON.stringify(held));
    markUrgent(w.dsp, { id: 'HELD', by: 'OP', why: 'now', at: at(0).toISOString() });
    markUrgent(w.dsp, { id: 'HELD', by: 'UX', why: 'again, by another', at: at(1).toISOString() });   // the first mark stays
    await w.tick(2);
    assert.deepEqual(w.line().front.map(f => [f.id, f.why]), [['HELD', 'OP: now']]);
    assert.deepEqual([...w.round(3), ...w.round(4)], ['IMPL-0', 'IMPL-1']);
    assert.equal(w.ledger().goals['HELD']!.status, 'verified');
    assert.deepEqual(w.answer().refused.filter(x => x.id === 'HELD').map(x => [x.code, x.owner]), [['goal-hold', 'DIRECTOR']]);
    await w.tick(5);
    assert.deepEqual(marks(w), ['HELD.json']);   // it still waits: the mark stays until it is placed or too old
    return {};
  }),
];
