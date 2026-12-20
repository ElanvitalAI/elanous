// E5/E6/E9/E10: setsid, double-fork, Windows and inherited descriptors are N/A (ledger and trigger registry only).
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createBody } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { emptyAgentState } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { buildWorkerCensus } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { observeCoordinatorOrgan, prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { gateRoomRequestLever } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export async function exercise(root: string) {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 20, 0, min));
  const file = prescriptionsPath(root, 'tc');
  const cards: string[] = [], cells: string[] = [];
  const home = join(root, 'stage-capacity');
  mkdirSync(home, { recursive: true });
  const gate = { id: 'pregate', owner: 'GATE-DESK', action: 'request room', why: 'cap binding', value: 2, target: 10, red: true };
  const review = { id: 'review', owner: 'REVIEW-LOOP', action: 'wake', why: 'tick starved', value: 0, target: 8, red: true };
  const missing = { ...gate, id: 'impl', owner: 'DSP', action: 'repair implementation output' };
  async function tick(min: number, stages: typeof gate[], sample = min) {
    writeFileSync(join(home, 'latest.json'), JSON.stringify({ schema: 'stage-capacity-desired@1', at: at(sample).toISOString(),
      verdict: { state: stages.some(s => s.red) ? 'front' : 'clear', front: stages.find(s => s.red)?.id ?? null }, stages, aux: { pregate_room: 0 } }));
    const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: at(min),
      stageFacts: () => ({ facts: { pregate_waiting: 6, pregate_desk_steady: 0 }, ageMin: 0 }), subTicks: () => ({}), actPort: { run: () => false },
      mail: { unread: () => [], ack() {}, reply() {}, fileGoal: (cell, _, owner) => { cells.push(`${owner}:${cell}`); return cell; } },
      proxyCard: { card: (to, _, body) => { cards.push(`${to}:${body}`); return true; } } });
    assert.ok(o.conductor, o.why);
    assert.equal(o.stageJam?.row ?? null, null);
    return o.conductor;
  }
  const orders = () => readRx(file).filter(r => r.id.startsWith('tc:conductor:'));
  assert.equal((await tick(0, [gate], -90)).result, 'stale-or-missing');
  assert.equal(orders().length, 0);
  const first = await tick(1, [gate, review]);
  assert.deepEqual(first.queued, ['review']);
  assert.deepEqual(orders().map(r => [r.actor, r.door, r.verify, r.due]), [['GATE-DESK', 'gate-room-request', 'stage_throughput:pregate > 2', at(61).toISOString()]]);
  const pull = subRxTick({ stateRoot: root, actor: 'GATE-DESK', now: at(2), levers: {
    'gate-room-request': gateRoomRequestLever({ scaleTick: () => ({ requested: [{ lane: 'pregate', slots: 2 }], pending: 1 }) }),
  } });
  assert.match(pull.pulled[0]!.why, /pregate \+2/u);
  assert.equal((await tick(3, [gate, review])).result, 'pending');
  assert.equal(orders().length, 1);
  const closed = await tick(4, [{ ...gate, value: 3 }, review]);
  assert.equal(closed.result, 'closed');
  assert.equal(closed.orders_closed_ratio, 1);
  assert.equal(orders()[0]?.status, 'verified');
  const db = openTriggerRegistry(root);
  try {
    const repo = resolve(import.meta.dir, '../../../..');
    registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/review-loop-agent.yaml'), repo), { now: at(0) });
    const wake = await tick(5, [review]);
    assert.equal(wake.owner, 'REVIEW-LOOP');
    assert.equal(listFires(db, 'review-loop-agent')[0]?.status, 'retry-wait');
    assert.equal((await tick(6, [review])).result, 'pending');
    assert.equal(listFires(db, 'review-loop-agent').length, 1);
  } finally { db.close(); }
  const expired = await tick(65, [review]);
  assert.equal(expired.front_red_stage_dwell_min, 60);
  assert.equal(expired.result, 'escalated');
  assert.equal(orders()[1]?.status, 'escalated');
  await tick(66, [review]);
  assert.equal(cards.length, 1);
  await tick(67, [missing]);
  await tick(68, [missing]);
  assert.deepEqual(cells, ['BRD:TC-NO-DOOR-IMPL-DSP']);
  assert.match(cards[1]!, /^OP:no-door/u);
  await tick(69, [{ ...gate, action: 'phase SURGE' }]);
  await tick(70, [{ ...review, action: 'raise budget' }]);
  assert.equal(cards.length, 4);
  assert.equal(orders().length, 2);
  assert.equal(readFileSync(join(dirname(file), 'conductor.jsonl'), 'utf8').trim().split('\n').length, 12);
}

// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited fd) is N/A. No process is launched.
export async function exerciseMeasurement(root: string) {
  const now = (minute: number) => new Date(Date.UTC(2026, 11, 21, 0, minute));
  const file = prescriptionsPath(root, 'tc');
  const orders = () => readRx(file).filter(r => r.id.startsWith('tc:conductor:'));
  const observe = async (minute: number) => {
    const o = await observeCoordinatorOrgan({ stateRoot: root, agentId: 'tc-super-agent', now: now(minute),
      stageFacts: () => ({ facts: {}, ageMin: 0 }), subTicks: () => ({}), actPort: { run: () => false },
      mail: { unread: () => [], ack() {}, reply() {} }, proxyCard: { card: () => true } });
    assert.ok(o.conductor, o.why);
    return o.conductor;
  };
  const home = join(root, 'loop-agents', 'dsp');
  mkdirSync(home, { recursive: true });
  const scan = async (minute: number, rosterReady: number, working: number, idle: number) => {
    const card = loadCard('dsp');
    const hands = Array.from({ length: working + idle }, (_, i) => ({ seat: `HAND-${i}`, home: 'TC',
      state: i < working ? 'working' as const : 'idle' as const }));
    const cells = Array.from({ length: rosterReady + 1 }, (_, i) => ({
      id: `CELL-${i}`, title: 'implement', status: 'yellow', paths: [], roster: i < rosterReady }));
    const body = createBody({ stateRoot: root, card }, {
      readHands: () => hands, readCells: () => ({ version: '0.4.22', cells }), readHints: () => ({}),
      modelFor() { throw new Error('unexpected dispatch'); }, hint() {}, unhint: () => false, post: () => null, wake: () => 'unused',
      readCensus: () => buildWorkerCensus({ hands, registry: [], discovery: null, census: null,
        policy: loadWorkerProfilePolicy(), now: +now(minute) }),
      writeWorkingHands: row => writeFileSync(join(home, 'working-hands.json'), JSON.stringify(row)),
    });
    await withPolicies(card.policies, () => Promise.resolve(body.observe({
      card, state: emptyAgentState(), now: now(minute), recall: null, level: 'L1' })));
  };
  const produce = (minute: number) => stageCapacityTick(root, +now(minute), 50, {
    idleWithWork: null, landsPerHour: 3, trainQueue: 50, pregateWaiting: 0, pregateRoom: 1 });

  await scan(-120, 20, 5, 0);
  const held = produce(0);
  assert.equal(held.verdict.state, 'held');
  assert.equal(held.stages.find(s => s.red)?.id, 'train');
  // A full train with few landings isolates land as the measured front.
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), JSON.stringify({ at: now(0).toISOString(),
    event: 'train.take', prs: Array.from({ length: 200 }, (_, i) => i + 1) }));
  produce(0);
  const first = await observe(0);
  assert.equal(first.stage, 'land');
  assert.equal(first.measurementOrders.length, 2);
  assert.deepEqual(orders().map(r => [r.actor, r.door, r.verify]), [
    ['BRD', 'brd-ready-refill', 'stage_throughput:supply measured'],
    ['DSP', 'dsp-reassign', 'stage_throughput:hands measured'],
    ['TRAIN-MANAGER', 'land-repair-lane', 'stage_throughput:land > 3'],
  ]);
  assert.match(orders()[0]!.symptom, /Restore current roster readiness measurement/u);
  assert.ok(orders().every(r => r.due === now(60).toISOString()));
  for (const order of orders()) {
    const pull = subRxTick({ stateRoot: root, actor: order.actor, now: now(1),
      levers: { [order.door]: () => ({ ok: true, why: 'accepted' }) } });
    assert.equal(pull.pulled[0]?.rx, order.id);
  }
  assert.equal((await observe(1)).closed.length, 0);
  assert.equal(orders().length, 3);

  await scan(2, 0, 1, 4);
  assert.equal(produce(2).verdict.front, 'supply');
  assert.equal((await observe(2)).closed.length, 2);
  assert.equal(orders().at(-1)?.actor, 'BRD');
  assert.equal(orders().at(-1)?.verify, 'stage_throughput:supply > 0');

  await scan(3, 20, 1, 4);
  const idle = produce(3);
  assert.equal(idle.aux.idle_with_work, 4);
  assert.equal((await observe(3)).owner, 'DSP');
  assert.equal(orders().at(-1)?.verify, 'stage_throughput:hands > 1');

  const stages = idle.stages.map(s => ({ ...s, value: s.target, red: false, below: false }));
  writeFileSync(join(root, 'stage-capacity', 'latest.json'), JSON.stringify({ ...idle, at: now(4).toISOString(), stages,
    verdict: { state: 'clear', front: null, unmeasured: [] } }));
  await observe(4);
  assert.equal(orders().length, 5);
  assert.ok(orders().every(r => r.status === 'verified'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TC-PIPELINE-CONDUCTOR-PROOF', title: 'TC orders the front stage and verifies throughput on the next sample',
  async run(ctx) {
    try { await exercise(ctx.universeRoot); return { ok: true }; }
    catch (e) { return { ok: false, diff: String(e) }; }
  },
}, {
  id: 'GOAL-TC-CONDUCTOR-UNMEASURED-HOLD-PROOF', title: 'TC restores missing readings while ordering the measured front',
  async run(ctx) {
    try { await exerciseMeasurement(ctx.universeRoot); return { ok: true }; }
    catch (e) { return { ok: false, diff: String(e) }; }
  },
}];
