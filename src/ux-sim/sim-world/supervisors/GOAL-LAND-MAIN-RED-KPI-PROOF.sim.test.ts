import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { mainRedTick } from '../../../land-graph/train/main-red-kpi.js';
import { ratchetIncident } from '../../../land-graph/train/main-red-state.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { loadCouncil, readSources } from '../../../kit/pipeline-council/node.js';
import { evalSignal } from '../../../kit/pipeline-council/index.js';
import { agentTriggerLoop } from '../../../loop-agent/v3/agent-trigger.js';
import { createBody } from '../../../loop-agent/bodies/train-manager.js';
import { loadCard } from '../../../loop-agent/card.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { placeRepair } from './GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';

// No process lifecycle changes (setsid, double-fork, sync-busy, reaper, Windows, inherited fd all N/A).
const prev = process.env.ELANOUS_STATE_DIR;
let root: string, dir: string, now: Date;
const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute));
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'land-kpi-'));
  process.env.ELANOUS_STATE_DIR = root;
  dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
  now = at(0);
});
afterEach(() => {
  if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
  rmSync(root, { recursive: true, force: true });
});
async function detect(head = 'a'.repeat(40), visible = at(10)) {
  const gate = mainRatchetGate(root, () => head, async () => now >= visible
    ? [{ number: 123, title: id, body: 'op-waiver:main-red', state: 'OPEN' }] : [], undefined, undefined, undefined, () => now);
  const id = 'MAIN-RED-' + head.slice(0, 12).toUpperCase();
  await gate.observe({ event: 'train.main-red', main: head, names: ['fixture'], signature: '["ratchet",1,["fixture"]]' });
  return { gate, id };
}
const set = (key: string, value: number) => setOpsValue({ key: 'main-red.yaml#' + key, value, by: 'OP', why: 'LAND scene' }, { stateRoot: root });
// Exercise the real sweep in process: worker startup on every simulated minute is outside this KPI scene.
test('LAND trigger and council follow the ledger. One launch, waiver PR by 10, green by 30, no slowdown', async () => {
  const period = 3;
  expect((await set('period_min', period)).ok).toBe(true);
  const loop = agentTriggerLoop('graphs/triggers/train-manager-agent.yaml', 'train-manager');
  expect(loop.trigger).toMatchObject({ condition: { max_wait_min: period, on_max_wait: 'fire' } });
  const { gate } = await detect();
  const { launches } = placeRepair(dir, 'fixture', at(1));
  expect(launches).toHaveLength(1);
  expect(launches[0]).toContain('op-waiver:main-red');
  now = at(10);
  await mainRedTick(root, now, gate.pin, undefined, {});
  expect(ratchetIncident(root)).toMatchObject({ fixPr: 123, waiver: true });
  now = at(30);
  await gate.landed(123, 'b'.repeat(40));
  expect(await mainRedTick(root, now, gate.pin, undefined, {})).toMatchObject({
    main_red_detect_to_repair_pr_min: 10, main_red_to_green_min: 30, main_red_minutes_per_day: 30,
    main_red_auto_repair_ratio: 1, train_slowdown_during_main_red: 0, breaches: [],
  });
  expect((await set('main_red_to_green_min', 29)).ok).toBe(true);
  expect((await mainRedTick(root, now, gate.pin, undefined, {}))?.breaches).toEqual(['main_red_to_green_min']);
  const { policy } = loadCouncil();
  const readings = await readSources({ ...policy, sources: { main_red: policy.sources.main_red! } }, root, +now);
  const signal = policy.signals.find(s => s.id === 'main_red_to_green_min')!;
  expect(evalSignal(signal, readings, +now)).toMatchObject({ stage: 'land', red: true, values: [30] });
});
test('failed dispatch triggers LAND self-breach, revert candidate and exactly one replacement', async () => {
  const { gate, id } = await detect();
  const ledger = readLedger({ dir });
  ledger.goals[id]!.status = 'failed';
  writeJsonAtomic(join(dir, 'ledger.json'), ledger);
  await gate.observe({ event: 'train.adapt', knob: 'train.max_cars', from: 4, to: 2 });
  now = at(5);
  const card = loadCard('train-manager');
  const body = createBody({ stateRoot: root, card }, {
    listPrs: async () => [], readLedger: () => [], post: () => null, policy: () => null,
    mainRed: time => mainRedTick(root, time, gate.pin, undefined, {}),
  });
  await tickAgent(card, body, { memory: fileAgentMemory(root, card.id, card.supervisor),
    post: () => null, beat() {}, speak() {}, llm: null }, now);
  const tick = JSON.parse(readFileSync(join(root, 'land-graph/main-red-kpi.json'), 'utf8'));
  expect(tick.breaches).toEqual(['main_red_auto_repair_ratio', 'train_slowdown_during_main_red']);
  const log = readFileSync(selfBreachLogPath(root, 'TRAIN-MANAGER'), 'utf8');
  expect(JSON.parse(log.split('\n')[0]!)).toMatchObject({ kpi: 'main_red_auto_repair_ratio', revertCandidate: 'a'.repeat(40) });
  expect(readLedger({ dir }).goals[id]?.status).toBe('verified');
  expect(placeRepair(dir, 'fixture', now).launches).toHaveLength(1);
  await mainRedTick(root, now, gate.pin, undefined, {});
  expect(readLedger({ dir }).goals[id]?.status).toBe('placed');
});

test('daily exposure sums incidents, open RED ages into both p90s and midnight clips exposure', async () => {
  const first = await detect();
  now = at(8);
  await first.gate.pin();
  now = at(10);
  await first.gate.pin();
  now = at(30);
  await first.gate.landed(123, 'b'.repeat(40));
  now = at(40);
  const { gate } = await detect('c'.repeat(40), at(2000));
  now = at(71);
  const report = await mainRedTick(root, now, gate.pin, undefined, {});
  expect(report).toMatchObject({ main_red_detect_to_repair_pr_min: 31, main_red_to_green_min: 31, main_red_minutes_per_day: 61 });
  expect(report?.breaches).toContain('main_red_minutes_per_day');
  now = new Date('2026-12-21T00:04:00Z');
  expect((await mainRedTick(root, now, gate.pin, undefined, {}))?.main_red_minutes_per_day).toBe(4);
});
