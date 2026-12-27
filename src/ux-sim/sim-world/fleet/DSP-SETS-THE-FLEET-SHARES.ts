// DSP-SETS-THE-FLEET-SHARES — deterministic proof of the fleet-share decision contract.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { decideFleetShare, controlFleetShares, type FleetShareKey, type ShareControlPolicy } from '../../../kit/dispatch/fleet-share-controller.js';
import { writeFleetAnswer, type FleetAnswer } from '../../../kit/dispatch/fleet-line.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resolveOpsValues } from '../../../kit/ops-values/reader.js';
import { world, at } from './dsp-line.js';
import { createBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

const policy: ShareControlPolicy = {
  step: 0.05, lookbackMin: 20, starvationRounds: 3, cooldownHours: 4,
  normalNoise: { landings: 1, green: 1, waiting: 1 },
  dspKeys: ['stage_share', 'feature_share', 'ask_share', 'measure_share', 'build_share_min'],
  floors: { stage_share: 0.1, feature_share: 0.1, ask_share: 0.1, measure_share: 0.1, build_share_min: 0.1 },
  maximums: { stage_share: 0.9, feature_share: 0.9, ask_share: 0.9, measure_share: 0.9, build_share_min: 0.9 },
};
const answer = (waiting: Record<string, number>, at = '2026-12-27T00:00:00.000Z'): FleetAnswer => ({
  contract: 'fleet-answer@1', at, run: 'sim', line_at: at, line_state: 'fresh',
  seats: { free: 3, freeByKind: { subagent: 3, 'child-harness': 2, mission: 1 } },
  metrics: { landings: 10, green: 20, waiting: Object.values(waiting).reduce((a, b) => a + b, 0) },
  roster: { BUILD: 0, PROOF: 1 }, placed: [], refused: [], waiting,
});
const values = (stage: Record<string, number> | number = { impl: 0.6, review: 0.2, repair: 0.1, 'cheap-check': 0.05, cleanup: 0.02, 'judge-evidence': 0.03 }): Record<FleetShareKey, any> => ({ stage_share: stage, feature_share: 0.4, ask_share: 0.2, measure_share: 0.5, build_share_min: 0.4 });

export async function runDspShareScene(seed: number, universeRoot = mkdtempSync(`${tmpdir()}/dsp-share-${seed}-`)): Promise<Record<string, unknown>> {
  // The conductor writes the answer and the DSP body reads it through its real tick entrance.
  const real = world(universeRoot, `dsp-share-${seed}`);
  real.add(real.row(`SIM-SCENE-PROOF-${seed}`, 'sim-scene', 100), real.row(`IMPL-BUILD-${seed}`, 'implement', 100));
  await real.tick(0);
  real.round(1, 0);
  const card = loadCard('dsp'), memory = fileAgentMemory(real.state, card.id, card.supervisor);
  const deps = {
    readHands: () => [], readCells: () => ({ version: '0.4.29', cells: [] }), readHints: () => ({}), post: () => null,
    controlFleetShares: (now: Date) => controlFleetShares(resolve(import.meta.dir, '../../../..'), real.state, now),
  } as unknown as DspDeps;
  const ports: AgentPorts = { memory, post: () => null, beat() {}, speak() {}, llm: null };
  const seedAnswer = (run: string, min: number, metrics = { landings: 10, green: 20, waiting: 4 }): void => writeFleetAnswer(real.dir, {
    contract: 'fleet-answer@1', at: at(min).toISOString(), run, line_at: at(min).toISOString(), line_state: 'fresh',
    seats: { free: 3, freeByKind: { subagent: 3, 'child-harness': 2, mission: 1 } }, metrics,
    roster: { [`SIM-SCENE-PROOF-${seed}`]: 0 }, placed: [], refused: [], waiting: { proof: 1 }, waitingByReason: { 'host-room': 1 },
  });
  for (const min of [1, 2, 3]) {
    seedAnswer(`run-${min}`, min);
    const tick = await tickAgent(card, createBody({ stateRoot: real.state, card }, deps), ports, at(min));
    assert.equal(tick.error, undefined);
  }
  const stageKey = 'fleet-conductor.yaml#mix.stage_share';
  const first = resolveOpsValues(real.state).rows.find(row => row.key === stageKey);
  assert.deepEqual(first?.value, { impl: 0.95, 'judge-evidence': 0.05 });
  // A pending step is held for judgment; a repeated answer run is not a second round.
  seedAnswer('run-4', 4); await tickAgent(card, createBody({ stateRoot: real.state, card }, deps), ports, at(4));
  assert.deepEqual(resolveOpsValues(real.state).rows.find(row => row.key === stageKey)?.value, first?.value);
  seedAnswer('run-5', 24, { landings: 0, green: 0, waiting: 20 });
  const rollbackTick = await tickAgent(card, createBody({ stateRoot: real.state, card }, deps), ports, at(24));
  assert.equal(rollbackTick.error, undefined);
  assert.deepEqual(resolveOpsValues(real.state).rows.find(row => row.key === stageKey)?.value, { impl: 1 });

  // A live person/seat override wins until its end time and is never replaced by DSP.
  const person = world(universeRoot, `person-${seed}`), personCard = loadCard('dsp'), personMemory = fileAgentMemory(person.state, personCard.id, personCard.supervisor);
  const personDeps = {
    readHands: () => [], readCells: () => ({ version: '0.4.29', cells: [] }), readHints: () => ({}), post: () => null,
    controlFleetShares: (now: Date) => controlFleetShares(resolve(import.meta.dir, '../../../..'), person.state, now),
  } as unknown as DspDeps;
  await setOpsValue({ key: stageKey, value: { impl: 0.8, 'judge-evidence': 0.2 }, by: 'OP', why: 'person override', untilMs: at(60).getTime() }, { stateRoot: person.state, now: at(0) });
  const personPorts: AgentPorts = { memory: personMemory, post: () => null, beat() {}, speak() {}, llm: null };
  for (const min of [1, 2, 3]) {
    writeFleetAnswer(person.dir, { contract: 'fleet-answer@1', at: at(min).toISOString(), run: `person-${min}`, line_at: at(min).toISOString(), line_state: 'fresh', seats: { free: 3, freeByKind: { subagent: 3 } }, metrics: { landings: 10, green: 20, waiting: 1 }, roster: { proof: 0 }, placed: [], refused: [], waiting: { proof: 1 } });
    const tick = await tickAgent(personCard, createBody({ stateRoot: person.state, card: personCard }, personDeps), personPorts, at(min));
    assert.equal(tick.error, undefined);
  }
  assert.deepEqual(resolveOpsValues(person.state).rows.find(row => row.key === stageKey)?.value, { impl: 0.8, 'judge-evidence': 0.2 });

  // The same answer.run is one observation, even when a later tick reads it again.
  const same = world(universeRoot, `same-${seed}`), sameCard = loadCard('dsp'), sameMemory = fileAgentMemory(same.state, sameCard.id, sameCard.supervisor);
  const sameDeps = {
    readHands: () => [], readCells: () => ({ version: '0.4.29', cells: [] }), readHints: () => ({}), post: () => null,
    controlFleetShares: (now: Date) => controlFleetShares(resolve(import.meta.dir, '../../../..'), same.state, now),
  } as unknown as DspDeps;
  const samePorts: AgentPorts = { memory: sameMemory, post: () => null, beat() {}, speak() {}, llm: null };
  const sameTick = async (run: string, min: number) => {
    writeFleetAnswer(same.dir, { contract: 'fleet-answer@1', at: at(min).toISOString(), run, line_at: at(min).toISOString(), line_state: 'fresh', seats: { free: 3, freeByKind: { subagent: 3 } }, metrics: { landings: 10, green: 20, waiting: 1 }, roster: { proof: 0 }, placed: [], refused: [], waiting: { proof: 1 } });
    const tick = await tickAgent(sameCard, createBody({ stateRoot: same.state, card: sameCard }, sameDeps), samePorts, at(min));
    assert.equal(tick.error, undefined);
  };
  await sameTick('same-run', 1); await sameTick('same-run', 2); await sameTick('new-run-2', 3);
  assert.equal(resolveOpsValues(same.state).rows.some(row => row.key === stageKey), false);
  await sameTick('new-run-3', 4);
  assert.deepEqual(resolveOpsValues(same.state).rows.find(row => row.key === stageKey)?.value, { impl: 0.95, 'judge-evidence': 0.05 });
  assert.equal(real.answer().contract, 'fleet-answer@1');
  const proof = decideFleetShare(answer({ proof: seed % 2 ? 4 : 3 }), values(), policy, { proof: 3 });
  assert.ok(proof, 'proof lane must move after three starved rounds');
  assert.equal(proof.key, 'stage_share');
  assert.equal((proof.value as Record<string, number>)['judge-evidence'], 0.08);
  // The protected red lane wins even when another lane has a larger queue.
  const red = decideFleetShare(answer({ review: 20, 'main-red': 1 }), values(), policy, { 'main-red': 3 });
  assert.ok(red);
  assert.equal(red.key, 'feature_share');
  // A lane at its floor cannot be drained to zero by a step.
  const floor = decideFleetShare(answer({ proof: 5 }), values({ impl: 0.1, review: 0.1, repair: 0.1, 'cheap-check': 0.1, cleanup: 0.1, 'judge-evidence': 0.5 }), policy, { proof: 3 });
  assert.equal(floor, null);
  return { seed, proof: proof.key, proofShare: (proof.value as Record<string, number>)['judge-evidence'], protected: red.key, floor: 0.1, realAnswer: true, ledgerShare: first?.value };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-SETS-THE-FLEET-SHARES', title: 'DSP changes one bounded fleet share from the fleet answer and roster',
  async run(ctx) { return { ok: true, ...(await runDspShareScene(ctx.seed, ctx.universeRoot)) }; },
}];
