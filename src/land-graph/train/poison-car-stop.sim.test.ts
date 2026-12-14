// TRAIN-POISON-CAR-STOP (0.4.13 P0 · 12-13 08:4x KST · owner TRAIN-MANAGER · implemented by OP)
// S: #44263 changed an agent.yaml without regenerating goal.yaml — the always-ratchet scripts/ratchets/agent-lint-refused.test.ts went
//    red on that head 63× since 12-12 17:34Z (classify-memory.json flaky["44263"].n = 63). The failing test file is outside the car,
//    so every red was «flaky suspect» → hold → park 600 s → re-ride in a bundle, and the bundle went red with it (#45887 …) · ~2 h 0 lands.
// Scene: one poison car ⊕ two healthy cars per ride.
//   ride 1 — the bundle is red → isolation lands the healthy cars; the poison car is re-checked once, then held (flaky suspect · key kept)
//   ride 2 — the suspect rides ALONE (check.suspect_rides_alone) · its same red again (check.poison_after_same_red 2) = culprit ·
//            the two new healthy cars land in their own bundle · the poison car is never in their train · no third ride
//   (b) the agent-lint ratchet names its own test file: a car that touched the lint's watched YAML owns it on the FIRST red
//       (diff-ratchets.yaml `touches`) · a car that did not stays on the old path (re-check → hold).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { diffRatchetsHit, loadDiffRatchets, redFailKey, runLandTrain, type CheckResult, type TrainPorts } from './body.js';
import { trainClassifyMemory } from './live.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const MAIN = 'b'.repeat(40);
const POISON = 44263;
const mk = (pr: number, files: string[], head = String(pr % 10).repeat(40)): Car => ({ pr, head, files, changedLines: 12, priorRefusals: 0, receipt: 'sim' });
// the live shape of #44263's red (train.jsonl 12-12 23:26Z): the agent-lint test ⊕ an unrelated host-path timeout · durations vary per host
const lintRed = (ms: string): CheckResult => ({ verdict: 'red', detail: 'ratchet@msb1 rc=1',
  signature: JSON.stringify([['ratchet', JSON.stringify(['ratchet', 1, [`RATCHET_TEST (fail) this tree adds no agent lint refusal against its merge base [${ms}ms]`,
    'RATCHET_TEST (fail) the current worktree obeys the host path ratchet', 'RATCHET_TEST   ^ this test timed out after 5000ms.']])]]),
  failingFiles: ['scripts/ratchets/agent-lint-refused.test.ts', 'scripts/ratchets/host-path-literals.test.ts'] });

async function ride(cars: Car[], memory: TrainPorts['classifyMemory'], ms = '812.4', mainProbe: CheckResult = { verdict: 'green', detail: 'main probe', signature: '' }) {
  const root = mkdtempSync(join(tmpdir(), 'train-poison-'));
  const events: Record<string, unknown>[] = [];
  const checked: number[][] = [];
  const ports: TrainPorts = {
    main: async () => MAIN,
    build: async (_base, cs) => ({ commit: 'c'.repeat(40), merged: [...cs], conflicts: [] }),
    check: async (_commit, _main, cs) => {
      if (!cs.length) return mainProbe;
      checked.push(cs.map((c) => c.pr));
      return cs.some((c) => c.pr === POISON) ? lintRed(ms) : { verdict: 'green', detail: 'green', signature: '' };
    },
    land: async () => ({ landed: true, detail: 'merged' }),
    now: () => 0,
    ledger: (e) => events.push(e),
    classifyMemory: memory,
  };
  try { return { result: await runLandTrain(cars, ports, policy, { root }), events, checked }; }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('the shipped policy turns the poison-car stop on (N = 2 · suspects ride alone)', () => {
  expect(policy.check.poisonAfterSameRed).toBe(2);
  expect(policy.check.suspectRidesAlone).toBe(true);
  // the key is the failing test names, durations dropped — two hosts' timings of one red are the same red
  expect(redFailKey(lintRed('1.0').signature!, [])).toEqual(redFailKey(lintRed('4999.9').signature!, []));
  expect(redFailKey(lintRed('1.0').signature!, [])).toContain('this tree adds no agent lint refusal against its merge base');
});

test('poison car 1 ⊕ healthy cars 2: held once, then out on the second same red — the healthy cars land both rides', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-poison-memory-'));
  const memory = trainClassifyMemory(join(dir, 'classify-memory.json'));
  // a car that does NOT touch the agent-lint sources: the generated-drift rule (b) stays out of it — this scene is rule (a)
  const poison = mk(POISON, ['src/kit/some/feature.ts'], 'e'.repeat(40));
  try {
    const one = await ride([poison, mk(45887, ['src/a.ts']), mk(45890, ['src/b.ts'])], memory, '812.4');
    expect(one.result.landed.map((l) => l.pr).sort()).toEqual([45887, 45890]);
    expect(one.result.culprits).toHaveLength(0);
    expect(one.result.sentBack.map((s) => s.pr)).toEqual([POISON]);
    expect(one.result.sentBack[0]!.park?.backoff).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'classify-memory.json'), 'utf8')).flaky[String(POISON)].key)
      .toContain('this tree adds no agent lint refusal against its merge base');

    // ride 2 (backoff over · same head · another host's timing) with two new healthy cars
    const two = await ride([poison, mk(45901, ['src/c.ts']), mk(45902, ['src/d.ts'])], memory, '2311.0');
    expect(two.events.find((e) => e.event === 'train.compose' && (e as { suspect?: unknown }).suspect)).toMatchObject({ cars: [POISON] });
    for (const cars of two.checked) if (cars.includes(POISON)) expect(cars).toEqual([POISON]);
    expect(two.result.culprits.map((c) => c.pr)).toEqual([POISON]);
    expect(two.result.culprits[0]!.why).toContain('poison-car: same red 2×');
    expect(two.result.sentBack).toHaveLength(0);
    expect(two.result.landed.map((l) => l.pr).sort()).toEqual([45901, 45902]);
    expect(two.events.find((e) => e.event === 'train.classify')).toMatchObject({ by: 'poison-car', choice: 'culprit', reds: 2, poisonAfter: 2 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('a different red on the held head is not the same red — held again, not blamed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-poison-other-'));
  const memory = trainClassifyMemory(join(dir, 'classify-memory.json'));
  memory.mark('flaky', POISON, 'e'.repeat(40), 1, ['graph engine map > every engine is mapped']);
  memory.mark('rechecked', POISON, 'e'.repeat(40));
  try {
    const r = await ride([mk(POISON, ['src/kit/some/feature.ts'], 'e'.repeat(40))], memory);
    expect(r.result.culprits).toHaveLength(0);
    expect(r.result.sentBack.map((s) => s.pr)).toEqual([POISON]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('(b) the agent-lint ratchet: a car that changed the lint\'s watched YAML owns the red on the FIRST red · others do not', async () => {
  const sig = lintRed('9.9').signature!;
  const named = lintRed('9.9').failingFiles!;
  expect(diffRatchetsHit(loadDiffRatchets(), named, sig, ['graphs/loop-agents/brd/agent.yaml']).map((r) => r.id)).toEqual(['agent-lint-refused']);
  expect(diffRatchetsHit(loadDiffRatchets(), named, sig, ['graphs/policies/dispatch.yaml']).map((r) => r.id)).toEqual(['agent-lint-refused']);
  expect(diffRatchetsHit(loadDiffRatchets(), named, sig, ['graphs/loop-agents/brd/soul/x.yaml', 'src/a.ts'])).toHaveLength(0);
  const dir = mkdtempSync(join(tmpdir(), 'train-poison-lint-'));
  try {
    const r = await ride([mk(POISON, ['graphs/loop-agents/brd/agent.yaml', 'src/x.ts'], 'f'.repeat(40))], trainClassifyMemory(join(dir, 'm.json')));
    expect(r.result.culprits.map((c) => c.pr)).toEqual([POISON]);
    expect(r.result.culprits[0]!.why).toContain('diff-ratchet:agent-lint-refused');
    expect(r.checked).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test('review r1: main probe not green (red with another signature shape · unmeasured) — the recurring red is never blamed on the car', async () => {
  for (const mainProbe of [{ verdict: 'red', detail: 'main red', signature: 'other shape' }, { verdict: 'unmeasured', detail: 'host down', signature: '' }] as CheckResult[]) {
    const dir = mkdtempSync(join(tmpdir(), 'train-poison-main-'));
    const memory = trainClassifyMemory(join(dir, 'classify-memory.json'));
    memory.mark('flaky', POISON, 'e'.repeat(40), 1, ['this tree adds no agent lint refusal against its merge base']);
    memory.mark('rechecked', POISON, 'e'.repeat(40));
    try {
      const r = await ride([mk(POISON, ['src/kit/some/feature.ts'], 'e'.repeat(40))], memory, '1.0', mainProbe);
      expect(r.result.culprits).toHaveLength(0);
      expect(r.events.some((e) => e.event === 'train.classify' && (e as { by?: string }).by === 'poison-car')).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
}, 60_000);

test('review r1: a held suspect that is a stacked child never rides ahead of its waiting parent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-poison-stack-'));
  const memory = trainClassifyMemory(join(dir, 'classify-memory.json'));
  const child: Car = { ...mk(45950, ['src/kit/child.ts'], '7'.repeat(40)), stackParent: 45949 };
  memory.mark('flaky', 45950, '7'.repeat(40), 1, ['some other test']);
  try {
    const r = await ride([mk(45949, ['src/kit/parent.ts'], '6'.repeat(40)), child], memory);
    expect(r.events.some((e) => e.event === 'train.compose' && (e as { suspect?: unknown }).suspect)).toBe(false);
    const landed = r.result.landed.map((l) => l.pr);
    expect(landed[0]).toBe(45949);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
