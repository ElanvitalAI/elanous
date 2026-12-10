import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runGraph } from '../../../graph-runner/runner.js';
import { join } from 'node:path';
import { decideLandStage, landStageObservation, liveOrganFacts } from '../../../kit/elan-organ/sources.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { simWorldScenarios } from './m4-land-stage.js';

test('registered 12-08 scene executes the actual trigger and records a receipt', async () => {
  const root = mkdtempSync(join(process.cwd(), '.m4-land-stage-scene-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const scene = simWorldScenarios.find(row => row.id === 'M4-LAND-STAGE-STALE-DIVERT');
    if (!scene) throw new Error('12-08 scene missing');
    const outcome = await scene.run({ universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.map(event => event.name)).toEqual(['land-stage.decision']);
    expect((events[0]!.data as { receiptId: string }).receiptId).toBeTruthy();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('land-stage observes train ledger rows and guardian snapshot without guessing eligibility', async () => {
  const root = mkdtempSync(join(process.cwd(), '.m4-land-stage-'));
  try {
    const ledgerDir = join(root, 'land-graph');
    const guardian = join(root, 'loop-agents', 'guardian');
    mkdirSync(ledgerDir, { recursive: true });
    mkdirSync(guardian, { recursive: true });
    const at = '2026-12-08T09:00:00.000Z';
    writeFileSync(join(ledgerDir, 'train.jsonl'), [
      JSON.stringify({ at, event: 'train.stale-divert', pr: 7 }),
      JSON.stringify({ at, event: 'train.compose', cars: [8] }),
      JSON.stringify({ at, event: 'train.compose', cars: [9, 10] }),
      JSON.stringify({ at: '2026-12-08T09:10:00.000Z', event: 'train.stale-divert', pr: 11 }),
      '{torn',
    ].join('\n'));
    writeFileSync(join(guardian, 'stage-slots.json'), JSON.stringify({ stages: { land: { cap: 4, waitP50Min: 7 } } })); // 출처: #44390 — 12-08 합성 원장(장면 리터럴)
    writeFileSync(join(guardian, 'stage-signals.jsonl'), JSON.stringify({ at, stage: 'land', waiting: 42, cap: 4 }) + '\n'); // 출처: #44390 — 12-08 합성 원장(장면 리터럴)
    const observation = landStageObservation(root, new Date('2026-12-08T09:05:00.000Z'));
    expect(observation).not.toBeString();
    if (typeof observation === 'string') throw new Error(observation);
    expect(observation.staleDiverts).toHaveLength(1);
    expect(observation.trains.map(row => row.cars)).toEqual([1, 2]);
    expect(observation.stageSlots).toEqual({ stages: { land: { cap: 4, waitP50Min: 7 } } }); // 출처: #44390 — 12-08 합성 원장(장면 리터럴)
    expect([observation.stage, observation.queueDepth, observation.waitP50Min, observation.signalAgeMs]).toEqual(['land', 42, 7, 300000]);
    expect(observation.eligibleSupply).toBeNull();
    const loaded = loadOrgans().find(row => row.name === 'land-stage');
    if (!loaded?.spec) throw new Error(`land-stage declaration unavailable: ${loaded?.errors.join(', ')}`);
    expect(loaded.spec.form.source).toBe('land-stage');
    const spec = loaded.spec;
    const facts = await liveOrganFacts(spec, root, new Date(at));
    expect(facts.pending?.map(row => row.id)).toEqual([
      `${join(ledgerDir, 'train.jsonl')}:1`, `${join(ledgerDir, 'train.jsonl')}:2`,
    ]);
    expect(facts.landStage?.stageSlots).toEqual({ stages: { land: { cap: 4, waitP50Min: 7 } } });
    expect([facts.landStage?.queueDepth, facts.landStage?.waitP50Min, facts.landStage?.signalAgeMs]).toEqual([42, 7, 0]);
    writeFileSync(join(guardian, 'stage-slots.json'), JSON.stringify({ stages: { land: { cap: 2, waitP50Min: 12 } } })); // 출처: #44390 — 12-08 합성 원장(장면 리터럴)
    writeFileSync(join(guardian, 'stage-signals.jsonl'), JSON.stringify({ at: '2026-12-08T08:59:00.000Z', stage: 'land', waiting: 9, cap: 2 }) + '\n'); // 출처: #44390 — 12-08 합성 원장(장면 리터럴)
    const changed = await liveOrganFacts(spec, root, new Date(at));
    expect(changed.pending).toEqual(facts.pending);
    expect(changed.landStage?.stageSlots).toEqual({ stages: { land: { cap: 2, waitP50Min: 12 } } });
    expect([changed.landStage?.queueDepth, changed.landStage?.waitP50Min, changed.landStage?.signalAgeMs]).toEqual([9, 12, 60000]);
    if (!facts.landStage || !changed.landStage) throw new Error('missing land-stage decision input');
    const first = decideLandStage(spec, facts.landStage, new Date(at));
    const second = decideLandStage(spec, changed.landStage, new Date(at));
    expect([first.slots.current, second.slots.current]).toEqual([4, 2]);
    expect([first.input.queueDepth, second.input.queueDepth]).toEqual([42, 9]);
    expect([first.input.waitP50Min, second.input.waitP50Min]).toEqual([7, 12]);
    expect([first.input.signalAgeMs, second.input.signalAgeMs]).toEqual([0, 60000]);
    expect(first.order).toBe('unchanged');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('land-stage policy orders main first but never expands on unobserved eligibility', () => {
  const spec = loadOrgans().find(row => row.name === 'land-stage')?.spec;
  if (!spec) throw new Error('land-stage declaration unavailable');
  const at = '2026-12-08T09:00:00.000Z';
  const observation = {
    ledgerKey: 'train.jsonl', stage: 'land' as const,
    staleDiverts: Array.from({ length: 18 }, (_, i) => ({ id: `stale-${i}`, since: at })),
    trains: Array.from({ length: 8 }, (_, i) => ({ id: `train-${i}`, since: at, cars: 1 })),
    stageSlots: { stages: { land: { cap: 4 } } }, queueDepth: 42, waitP50Min: 7, signalAgeMs: 0,
    eligibleSupply: null,
  };
  const decision = decideLandStage(spec, observation, new Date(at));
  expect(decision.staleDiverts).toBe(18);
  expect(decision.singleCarRatio).toBe(1);
  expect(decision.order).toBe('main-first');
  expect(decision.slots).toEqual({ current: 4, target: 4 });
  expect(decision.blocked).toBe('eligible supply unobserved; no expansion or PR promotion');
});

test('land-stage trigger runs its declared captain and writes a decision', async () => {
  const root = mkdtempSync(join(process.cwd(), '.m4-land-stage-'));
  const old = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const at = new Date().toISOString();
    const ledger = join(root, 'land-graph');
    const guardian = join(root, 'loop-agents', 'guardian');
    mkdirSync(ledger, { recursive: true });
    mkdirSync(guardian, { recursive: true });
    writeFileSync(join(ledger, 'train.jsonl'), [
      ...Array.from({ length: 18 }, () => JSON.stringify({ at, event: 'train.stale-divert' })),
      JSON.stringify({ at, event: 'train.compose', cars: [1] }),
    ].join('\n') + '\n');
    writeFileSync(join(guardian, 'stage-slots.json'), JSON.stringify({ stages: { land: { cap: 4, waitP50Min: 7 } } })); // 출처: #44390 — 12-08 합성 원장(장면 리터럴)
    writeFileSync(join(guardian, 'stage-signals.jsonl'), JSON.stringify({ at, stage: 'land', waiting: 42, cap: 4 }) + '\n'); // 출처: #44390 — 12-08 합성 원장(장면 리터럴)
    const run = await runGraph(join(process.cwd(), 'graphs/triggers/land-stage-organ.yaml'), { quiet: true, deps: { root } });
    if (run.status !== 'done') {
      const child = run.unitCalls?.[0]?.childRunId;
      throw new Error(child ? readFileSync(join(root, 'graph-runs', 'land-stage-captain', `${child}.json`), 'utf8') : JSON.stringify(run));
    }
    expect(run.status).toBe('done');
    const decision = JSON.parse(readFileSync(join(root, 'elan/organs/land-stage/decisions.jsonl'), 'utf8').trim());
    expect(decision.order).toBe('main-first');
    expect(decision.slots).toEqual({ current: 4, target: 4 });
    const childId = run.unitCalls?.[0]?.childRunId;
    if (!childId) throw new Error('captain child run missing');
    const child = JSON.parse(readFileSync(join(root, 'graph-runs', 'land-stage-captain', `${childId}.json`), 'utf8'));
    const receiptNode = child.nodes.find((node: { nodeId: string }) => node.nodeId === 'receipt');
    expect(receiptNode.ok).toBe(true);
    const receipt = JSON.parse(receiptNode.output).result;
    const receiptRow = JSON.parse(readFileSync(receipt.ledgerPath, 'utf8').trim().split('\n').at(-1)!);
    expect(receiptRow.details.order).toBe('main-first');
    expect(receiptRow.details.slots).toEqual({ current: 4, target: 4 });
  } finally {
    if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = old;
    rmSync(root, { recursive: true, force: true });
  }
});

test('land-stage reports an unreadable snapshot rather than an empty observation', () => {
  const root = mkdtempSync(join(process.cwd(), '.m4-land-stage-'));
  try {
    expect(landStageObservation(root)).toStartWith('land stage observation unreadable:');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
