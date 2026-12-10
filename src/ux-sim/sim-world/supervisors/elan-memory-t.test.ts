// ELAN-MEMORY-T-1 — baseline RED, then the real exported handler.
// Done-when: bun test src/ux-sim/sim-world/supervisors/elan-memory-t.test.ts passes
// against the real exported handler for second-pass p50, the reaction-ratio KPI,
// and a non-target input that keeps the existing recall result.
import { expect, test } from 'bun:test';
import { loadMemoryPolicy, recall, rememberTreatment, type MemorySeed } from '../../../kit/immune/memory-ledger.js';
import type { AntigenSignature } from '../../../kit/immune/types.js';
import type { SimWorldScenarioContext } from '../types.js';
import { measureMemoryT, simWorldScenarios, type MemoryTSample } from './elan-memory-t.js';

const FIRST_MS = 400;
const SECOND_MS = 80;
const VERIFIED = 'abcdabcdabcdabcdabcdabcdabcdabcdabcdabcd';

const signature: AntigenSignature = {
  zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: 'car-17',
};
const other: AntigenSignature = {
  zone: 'host', antigen: 'car-left-queue', cause: 'unloaded', target: 'car-17',
};
const treatment = { action: 'requeue', target: 'car-17', undo: 'drop-row' };
const seed: MemorySeed = {
  signature, treatment, reason: 'The car left the queue without a landing receipt', simReplaySha: VERIFIED,
};

const sample = (pass: 1 | 2, latencyMs: number, at: string): MemoryTSample => ({
  pass, signature, latencyMs, at,
});

test('ELAN-MEMORY-T-1 records the pre-change RED: recall has no second-pass latency', () => {
  const policy = loadMemoryPolicy();
  const now = Date.parse('2026-12-08T00:00:00Z');
  const row = rememberTreatment(seed, { at: '2026-12-07T00:00:00Z', eventId: 'requeue-17', result: 'success' });
  const hit = recall(signature, [row], policy, now);
  expect(hit.kind).toBe('hit');
  expect('latencyMs' in hit).toBe(false);
  expect('p50Ms' in hit).toBe(false);
});

test('ELAN-MEMORY-T-1 second-pass p50 is shorter and the reaction ratio is recorded', () => {
  const measured = measureMemoryT([
    sample(1, FIRST_MS, '2026-12-07T00:00:00Z'),
    sample(2, SECOND_MS, '2026-12-07T01:00:00Z'),
  ]);
  expect(measured.red).toBe(false);
  expect(measured.secondP50Ms).toBe(SECOND_MS);
  expect(measured.secondP50Ms < measured.firstP50Ms).toBe(true);
  expect(measured.reactionRatio).toBe(SECOND_MS / FIRST_MS);
  expect(measured.kpi).toEqual({
    name: 'memory-t-reaction-ratio',
    firstP50Ms: FIRST_MS,
    secondP50Ms: SECOND_MS,
    ratio: SECOND_MS / FIRST_MS,
  });
  expect(measured.recall.kind).toBe('hit');
});

test('ELAN-MEMORY-T scene records the exported handler KPI and non-target result', async () => {
  const events: Array<{ name: string; data: Record<string, unknown> }> = [];
  const context = {
    scenarioId: 'ELAN-MEMORY-T',
    recorder: { event: (name: string, data: Record<string, unknown>) => events.push({ name, data }) },
  } as unknown as SimWorldScenarioContext; // This scenario only uses the recorder event stub.
  const result = await simWorldScenarios[0]!.run(context);
  expect(result).toEqual({ ok: true });
  expect(events[0]).toMatchObject({
    name: 'sup:elan-memory-t',
    data: { firstP50Ms: FIRST_MS, secondP50Ms: SECOND_MS,
      kpi: { ratio: SECOND_MS / FIRST_MS }, recallKind: 'hit', nonTarget: { kind: 'miss' } },
  });
});

test('ELAN-MEMORY-T-1 keeps the existing recall result for a non-target input', () => {
  const policy = loadMemoryPolicy();
  const now = Date.parse('2026-12-08T00:00:00Z');
  const row = rememberTreatment(seed, { at: '2026-12-07T00:00:00Z', eventId: 'requeue-17', result: 'success' });
  const existing = recall(other, [row], policy, now);
  const measured = measureMemoryT([
    sample(1, FIRST_MS, '2026-12-07T00:00:00Z'),
    sample(2, SECOND_MS, '2026-12-07T01:00:00Z'),
  ], other);
  expect(existing).toEqual({ kind: 'miss' });
  expect(measured.nonTarget).toEqual(existing);
});
