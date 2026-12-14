// TRAIN-CLASSIFY-DIFF-RATCHET ⊕ TRAIN-CLASSIFY-MEMORY (12-09 · pair cell TRAIN-CLASSIFY-RED-SAME-SIG-CULPRIT)
// Scene: a one-car train goes red. ① a diff-scoped ratchet (graphs/policies/diff-ratchets.yaml) names only its own test file —
// the car is the culprit on the FIRST red (no re-check, no hold, no re-ride). ② any other red outside the car is still re-checked
// once, then held. ③ the re-check and the flaky hold survive a serve restart (the memory file next to the queue): the same head
// comes back and is held without a second re-check · a new head starts clean.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { diffRatchetsHit, loadDiffRatchets, runLandTrain, type CheckResult, type TrainPorts } from './body.js';
import { trainClassifyMemory } from './live.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const MAIN = 'b'.repeat(40);
const car = (head = 'a'.repeat(40)): Car => ({ pr: 7001, head, files: ['src/feature/new.ts'], changedLines: 12, priorRefusals: 0, receipt: 'sim' });
// the shape of a live RATCHET_PREFLIGHT red (train.slim.jsonl 12-09 06:45 · #44147)
const NUMGUARD_RED: CheckResult = { verdict: 'red', detail: 'ratchet red',
  signature: JSON.stringify([['ratchet', 'RATCHET_TEST (fail) 게이트 자기검증 — 검사기가 실제로 «문다» > NUMGUARD — diff 상한과 src/apps/scripts/test 전체 예외 원장을 검사한다 [246.55ms]']]),
  failingFiles: ['test/rules-contract.test.ts'] };
const OTHER_RED: CheckResult = { verdict: 'red', detail: 'other red',
  signature: JSON.stringify([['ratchet', 'RATCHET_TEST (fail) graph engine map > every engine is mapped [3.1ms]']]),
  failingFiles: ['src/self-implement/graph-engine-map.test.ts'] };

async function ride(cars: Car[], red: CheckResult, memory?: TrainPorts['classifyMemory']) {
  const root = mkdtempSync(join(tmpdir(), 'train-diff-ratchet-'));
  const events: Record<string, unknown>[] = [];
  let carChecks = 0;
  const ports: TrainPorts = {
    main: async () => MAIN,
    build: async (_base, cs) => ({ commit: 'c'.repeat(40), merged: [...cs], conflicts: [] }),
    check: async (_commit, _main, cs) => {
      if (!cs.length) return { verdict: 'green', detail: 'main probe', signature: '' };
      carChecks++;
      return red;
    },
    land: async () => ({ landed: false, detail: 'unexpected' }),
    now: () => 0,
    ledger: (e) => events.push(e),
    ...(memory ? { classifyMemory: memory } : {}),
  };
  try { return { result: await runLandTrain(cars, ports, policy, { root }), events, carChecks: () => carChecks }; }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('the shipped diff-ratchets policy names the ratchets the 12-09 refusals came from', () => {
  const ids = loadDiffRatchets().map((r) => r.id);
  for (const id of ['rules-rereview', 'numguard', 'host-literals-new', 'feature-maturity']) expect(ids).toContain(id);
  // a file match alone is not enough: rules-contract also holds whole-tree checks
  expect(diffRatchetsHit(loadDiffRatchets(), ['test/rules-contract.test.ts'], 'RATCHET_TEST (fail) some whole-tree rule')).toHaveLength(0);
});

test('a diff-scoped ratchet red is the car\'s own failure on the first red — culprit, no re-check, no hold', async () => {
  const { result, events, carChecks } = await ride([car()], NUMGUARD_RED);
  expect(result.culprits.map((c) => c.pr)).toEqual([7001]);
  expect(result.culprits[0]!.why).toContain('diff-ratchet:numguard');
  expect(result.sentBack).toHaveLength(0);
  expect(carChecks()).toBe(1);
  expect(events.some((e) => e.event === 'train.recheck')).toBe(false);
  expect(events.find((e) => e.event === 'train.classify')).toMatchObject({ by: 'diff-ratchet', choice: 'culprit', ratchet: 'numguard' });
}, 60_000);

test('a red outside the car that is not a diff ratchet is still re-checked once, then held', async () => {
  const { result, carChecks } = await ride([car()], OTHER_RED);
  expect(result.culprits).toHaveLength(0);
  expect(carChecks()).toBe(2);
  expect(result.sentBack.map((s) => s.pr)).toEqual([7001]);
  expect(result.sentBack[0]!.park?.backoff).toBe(true);
}, 60_000);

test('the re-check and flaky hold survive a serve restart (memory file next to the queue) · a new head starts clean', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-classify-memory-'));
  const file = join(dir, 'train', 'classify-memory.json');
  try {
    const first = await ride([car()], OTHER_RED, trainClassifyMemory(file));
    expect(first.carChecks()).toBe(2);
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(saved.rechecked['7001']).toBe('a'.repeat(40));
    expect(saved.flaky['7001']).toMatchObject({ head: 'a'.repeat(40), n: 1 });
    // «serve restart»: a fresh port over the same file — the parked car comes back on the same head: no second re-check, and the
    // same red again on that head is the car's own (TRAIN-POISON-CAR-STOP · check.poison_after_same_red 2) — culprit, no third ride
    const again = await ride([car()], OTHER_RED, trainClassifyMemory(file));
    expect(again.carChecks()).toBe(1);
    expect(again.result.culprits.map((c) => c.pr)).toEqual([7001]);
    expect(again.result.sentBack).toHaveLength(0);
    expect(again.events.find((e) => e.event === 'train.classify')).toMatchObject({ by: 'poison-car', choice: 'culprit', reds: 2 });
    // a new head (the author pushed) is measured again from the start
    const fresh = await ride([car('d'.repeat(40))], OTHER_RED, trainClassifyMemory(file));
    expect(fresh.carChecks()).toBe(2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
