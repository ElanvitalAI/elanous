import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { emptyBoard, organTick, parseOrganSpec, type OrganFacts } from '../../../kit/elan-organ/index.js';
import type { SimWorldScenario } from '../types.js';

// Independent host observations must recover leadership even when the work source is unavailable.
// Observation: elect moves + captain history; basis: shipped captain order + host facts;
// recovery: one surviving captain, or null when no candidate is alive. Work stays paused.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-CAPTAIN-REELECT-ON-HOST-LOSS-PROOF',
  title: 'Host loss elects one surviving captain while the work source is unavailable',
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, '../elan-organ/union-scale-out.facts.yaml'), 'utf8')) as {
      startedAt: string; hosts: [string, string]; workers: { id: string; host: string }[];
    };
    const { spec, errors } = parseOrganSpec(readFileSync(join(import.meta.dir,
      '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8'));
    assert.ok(spec, errors.join(', '));
    assert.equal(spec.level, 'live');
    const [lostHost, survivorHost] = world.hosts;
    const hosts: Record<string, 'up' | 'down'> = { [lostHost]: 'up', [survivorHost]: 'up' };
    const facts: OrganFacts = {
      pending: world.workers.slice(0, spec.form.unitsAtLeast).map(w => ({ id: w.id, since: world.startedAt })),
      hands: null, members: { convener: 'up', doctor: 'up' }, hosts,
      placement: { convener: lostHost, doctor: survivorHost, ...Object.fromEntries(world.workers.map(w => [w.id, w.host])) },
    };
    let assigned = 0;
    const now = new Date(world.startedAt);
    const formed = await organTick(spec, null, facts, emptyBoard(), now, {
      assign: () => world.workers[assigned++]!.id,
    });
    assert.equal(formed.state.captain?.key, 'convener');
    const paused = { ...facts, pending: null, unreadable: 'synthetic source disconnect' };
    const untouched = structuredClone(formed.state);
    // Unknown host observations alone must not cause an election.
    const unknown = await organTick(spec, formed.state, { ...paused, hosts: {} }, formed.board, now);
    assert.deepEqual(unknown.state.captain, formed.state.captain);
    assert.deepEqual(unknown.moves, []);

    hosts[lostHost] = 'down'; // Inject confirmed host loss; member heartbeats deliberately remain stale/up.
    const recovered = await organTick(spec, formed.state, paused, formed.board, now);
    const survivor = formed.state.slots.find(s => world.workers.some(w => w.id === s.body && w.host === survivorHost))!;
    assert.ok(survivor);
    assert.equal(recovered.state.captain?.key, survivor.id);
    assert.equal(recovered.state.stats.reelections, 1); // Cell contract: exactly one new captain.
    assert.deepEqual(recovered.moves.map(m => m.kind), ['elect']);
    assert.equal(recovered.moves[0]!.shadow, false);
    assert.match(recovered.moves[0]!.why, /down/);
    assert.deepEqual(recovered.state.slots, untouched.slots);
    assert.deepEqual(recovered.state.units, untouched.units);
    assert.deepEqual(recovered.board, formed.board);
    assert.deepEqual(formed.state, untouched);
    const repeated = await organTick(spec, recovered.state, paused, recovered.board, now);
    assert.deepEqual(repeated.moves, []);
    assert.deepEqual(repeated.state.captain, recovered.state.captain);
    assert.equal(repeated.state.stats.reelections, 1);
    // E1: the old convener and its host return, but the surviving captain keeps command.
    const reconnected = await organTick(spec, repeated.state, {
      ...paused, hosts: { ...hosts, [lostHost]: 'up' }, members: { ...paused.members, convener: 'up' },
    }, repeated.board, now);
    assert.deepEqual(reconnected.state.captain, recovered.state.captain, 'reconnected old captain must not reclaim command');
    assert.deepEqual(reconnected.moves, []);
    assert.equal(reconnected.state.stats.reelections, 1);
    // A task captain also loses its host: no dead slot may win over the surviving resident.
    const taskLoss = await organTick(spec, recovered.state, {
      ...paused, placement: { ...paused.placement, doctor: lostHost },
      hosts: { [lostHost]: 'up', [survivorHost]: 'down' }, members: { convener: 'down', doctor: 'up' },
      bodies: Object.fromEntries(world.workers.map(w => [w.id, 'down' as const])),
    }, recovered.board, now);
    assert.equal(taskLoss.state.captain?.key, 'doctor');
    assert.deepEqual(taskLoss.moves.map(m => m.kind), ['elect']);
    const unavailable = await organTick(spec, recovered.state, {
      ...paused, hosts: { [lostHost]: 'down', [survivorHost]: 'down' },
    }, recovered.board, now);
    assert.equal(unavailable.state.captain, null);
    assert.deepEqual(unavailable.moves, []);
    ctx.recorder.event('captain.host-loss', {
      before: formed.state.captain, after: recovered.state.captain, moves: recovered.moves,
      history: recovered.state.stats.captains, repeatedMoves: repeated.moves, noSurvivor: unavailable.state.captain,
    });
    return { ok: true };
  },
}];
