import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { writeRuns } from '../../../kit/run-table/index.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { takeGoalQueue } from '../../../kit/fleet-conductor/goal-queue.js';
import { createBody, liveDeps, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { coordinatorKpi } from '../../../loop-agent/v3/tick-kpi.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T11:00:00Z'); // 389 goals waited while the fleet had seats free, and DSP read «met»
const at = (min: number) => new Date(NOW + min * 60_000); // not-policy: minutes to milliseconds

function world(root: string) {
  const card = loadCard('dsp'), memory = fileAgentMemory(root, card.id, card.supervisor), live = liveDeps(root, card);
  const dir = agentHome(root, 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const goals: Record<string, Row> = {};
  const wait = (id: string, code: string, min: number, more: Partial<Row> = {}) => {
    goals[id] = { id, status: 'verified', at: at(-min).toISOString(), goal: `Build ${id}`, triedHosts: [], attempts: 0,
      wait: { since: at(-min).toISOString(), at: at(0).toISOString(), code, why: `held by ${code}` }, ...more } as unknown as Row;
  };
  const save = (free: number | null, min: number) => {
    writeRuns(dir, { goals: goals as never, batches: {} }, at(min));   // the page as the conductor writes it with its ledger
    writeFileSync(join(dir, 'refill.json'), JSON.stringify(free === null ? { at: at(min - 90).toISOString(), room: { a: 9 } } : { at: at(min).toISOString(), room: { a: free, b: 0 } }));
  };
  let looked = '';
  const deps = { readHands: () => { looked = (seats() as unknown as { at: string }).at; return []; }, readCells: () => ({ version: '0.4.26', cells: [] }), readHints: () => ({}), post: () => null,
    lookAtSeats: live.lookAtSeats, writeSeats: live.writeSeats, stepForSeats: live.stepForSeats, writeFleetLine: live.writeFleetLine } as unknown as DspDeps;
  const tick = async (free: number | null, min: number) => {
    save(free, min);
    const r = await tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post: () => null, beat() {}, speak() {}, llm: null }, at(min));
    assert.equal(r.error, undefined);
    assert.equal(looked, at(min).toISOString(), 'the look is on disk before the hands are read');
    takeGoalQueue(dir, goals, 100).settle();
    return r.acted.filter(a => a.startsWith('seat-goals'));
  };
  const seats = () => JSON.parse(readFileSync(join(agentHome(root, 'dsp'), 'fleet-seats.json'), 'utf8')) as { kpi: { seat_and_goal_min: number | null }; held: Record<string, number>; acts: { way: string; before: number | null; after?: number | null; helped?: boolean }[] };
  return { goals, wait, tick, seats, kpi: (min: number) => coordinatorKpi('dsp', 'DSP', root, at(min)) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SEATS-AND-GOALS-MEET',
  title: 'Free fleet seats next to waiting goals are counted, and DSP moves the largest hold',
  async run({ universeRoot, recorder }) {
    try {
      const w = world(universeRoot);
      for (let i = 0; i < 6; i++) w.wait(`LATE-${i}`, 'place-time', 100 - i);
      w.wait('NEW', 'place-time', 5);
      for (let i = 0; i < 3; i++) w.wait(`LANE-${i}`, 'file-lane', 200);
      for (let i = 0; i < 9; i++) w.wait(`SAME-${i}`, 'same-failure', 300);   // they wait for work that already runs
      for (let i = 0; i < 9; i++) { w.wait(`CAUSE-${i}`, 'cause-first', 300); w.wait(`CAP-${i}`, 'repair-cap', 300); }   // held on purpose
      // No seat is free, or the room is not known: nothing to move, and an unknown room is never zero minutes.
      assert.deepEqual(await w.tick(null, 0), []);
      assert.equal(w.seats().kpi.seat_and_goal_min, null);
      assert.equal(w.kpi(0)?.ok, null);
      assert.deepEqual(await w.tick(0, 10), []);
      // A seat is free: every hold gets its own step in the same tick. The longest waiting go first; the conductor still launches them.
      assert.deepEqual((await w.tick(2, 20)).sort(), ['seat-goals:wait:file-lane', 'seat-goals:wait:place-time']);
      // They are named in DSP's line for the fleet (FLEET-PLACES-BY-THE-DSP-LINE), the one way to the front.
      assert.deepEqual((JSON.parse(readFileSync(join(agentHome(universeRoot, 'dsp'), 'fleet-line.json'), 'utf8')) as { front: { id: string; rule: string }[] }).front.map(f => `${f.id} ${f.rule}`).sort(), ['LATE-0', 'LATE-1', 'LATE-2', 'LATE-3'].map(id => `${id} longest-wait`));
      assert.ok(Object.values(w.goals).every(g => g.status === 'verified'));
      assert.equal(w.seats().kpi.seat_and_goal_min, 0);
      assert.deepEqual(failures(universeRoot).map(f => f.ref), ['fleet-wait:file-lane']);
      // Half an hour later the hold still has its seven goals: going first was not the cause, and one repair opens for it.
      assert.deepEqual(await w.tick(2, 40), []);
      assert.deepEqual(await w.tick(2, 50), []);
      assert.deepEqual(w.seats().acts.filter(a => a.way === 'first').map(a => [a.before, a.after, a.helped]), [[7, 7, false]]);
      assert.deepEqual([w.kpi(50)?.ok, w.kpi(50)?.line.startsWith('seat_and_goal_min 30')], [false, true]);
      await w.tick(2, 60);
      const refs = () => failures(universeRoot).map(f => f.ref).sort();
      assert.deepEqual(refs(), ['fleet-wait:file-lane', 'fleet-wait:place-time']);
      assert.deepEqual(await w.tick(2, 80), []);   // both repairs are open, and what waits rightly is left alone
      // Six hours on file-lane is still there: a second repair. After that one RUN-DOCTOR gets it, once, and no third repair opens.
      await w.tick(2, 390);
      assert.equal(failures(universeRoot).find(f => f.ref === 'fleet-wait:file-lane')?.count, 2);
      await w.tick(2, 760);
      assert.deepEqual(failures(universeRoot).filter(f => f.by === 'RUN-DOCTOR').map(f => [f.ref, f.count]), [['fleet-wait:file-lane:after-two-repairs', 1]]);
      await w.tick(2, 1130);
      assert.equal(failures(universeRoot).find(f => f.ref === 'fleet-wait:file-lane')?.count, 2);
      recorder.event('dsp.seats', { kpi: w.seats().kpi, held: w.seats().held });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'free seats and waiting goals do not meet', diff: String(e).replace(/\s+/g, ' ') }; }
  },
}];
