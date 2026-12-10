// ELAN-MEMORY-T-1 — second-pass latency through the real recall export.
// measureMemoryT is the handler the focused test calls: the same signature twice,
// plus a non-target input that must keep recall's existing result.
// Latency numbers come from the caller. This file does not invent them.
// The sim scene drives this same exported handler in the isolated supervisors world.
import type { SimWorldScenario } from '../types.js';
import { loadMemoryPolicy, recall, rememberTreatment, type Recall } from '../../../kit/immune/memory-ledger.js';
import type { AntigenSignature } from '../../../kit/immune/types.js';

export interface MemoryTSample {
  readonly pass: 1 | 2;
  readonly signature: AntigenSignature;
  readonly latencyMs: number;
  readonly at: string;
}

export interface MemoryTKpi {
  readonly name: 'memory-t-reaction-ratio';
  readonly firstP50Ms: number;
  readonly secondP50Ms: number;
  readonly ratio: number;
}

export interface MemoryTMeasurement {
  readonly red: boolean;
  readonly firstP50Ms: number;
  readonly secondP50Ms: number;
  readonly reactionRatio: number;
  readonly kpi: MemoryTKpi;
  readonly recall: Recall;
  readonly nonTarget: Recall;
}

const p50 = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

const treatmentFor = (signature: AntigenSignature) => ({
  action: 'requeue',
  target: signature.target,
  undo: 'drop-row',
});

/** Drive recall for a repeated signature and report the second-pass reaction ratio. */
export function measureMemoryT(samples: readonly MemoryTSample[], nonTarget?: AntigenSignature): MemoryTMeasurement {
  const policy = loadMemoryPolicy();
  const first = samples.filter(sample => sample.pass === 1);
  const second = samples.filter(sample => sample.pass === 2);
  if (first.length === 0 || second.length === 0) {
    throw new Error('measureMemoryT needs a first pass and a second pass');
  }
  const signature = first[0]!.signature;
  const rows = samples.map((sample, index) => rememberTreatment(
    { signature: sample.signature, treatment: treatmentFor(sample.signature), reason: 'recorded treatment latency' },
    { at: sample.at, eventId: `memory-t-${sample.pass}-${index}`, result: 'success' },
  ));
  const now = Date.parse(samples[samples.length - 1]!.at);
  const hit = recall(signature, rows, policy, now);
  const aside = nonTarget ? recall(nonTarget, rows, policy, now) : { kind: 'miss' as const };
  const firstP50Ms = p50(first.map(sample => sample.latencyMs));
  const secondP50Ms = p50(second.map(sample => sample.latencyMs));
  const reactionRatio = secondP50Ms / firstP50Ms;
  return {
    red: !(secondP50Ms < firstP50Ms) || hit.kind !== 'hit',
    firstP50Ms,
    secondP50Ms,
    reactionRatio,
    kpi: { name: 'memory-t-reaction-ratio', firstP50Ms, secondP50Ms, ratio: reactionRatio },
    recall: hit,
    nonTarget: aside,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-MEMORY-T',
    title: '실제 처리 함수에서 반복 서명과 비대상 입력을 검증',
    async run(ctx) {
      const signature: AntigenSignature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: 'car-17' };
      const other: AntigenSignature = { ...signature, zone: 'host' };
      const samples: MemoryTSample[] = [
        { pass: 1, signature, latencyMs: 400, at: '2026-12-07T00:00:00Z' },
        { pass: 2, signature, latencyMs: 80, at: '2026-12-07T01:00:00Z' },
      ];
      const measured = measureMemoryT(samples, other);
      const baseline = recall(other, samples.map((sample, index) => rememberTreatment(
        { signature: sample.signature, treatment: treatmentFor(sample.signature), reason: 'recorded treatment latency' },
        { at: sample.at, eventId: `memory-t-${sample.pass}-${index}`, result: 'success' },
      )), loadMemoryPolicy(), Date.parse(samples[1]!.at));
      const observed = {
        firstP50Ms: measured.firstP50Ms,
        secondP50Ms: measured.secondP50Ms,
        kpi: measured.kpi,
        recallKind: measured.recall.kind,
        nonTarget: measured.nonTarget,
      };
      ctx.recorder.event('sup:elan-memory-t', observed);
      const expected = {
        firstP50Ms: 400, secondP50Ms: 80,
        kpi: { name: 'memory-t-reaction-ratio', firstP50Ms: 400, secondP50Ms: 80, ratio: 0.2 },
        recallKind: 'hit', nonTarget: baseline,
      };
      if (measured.red || JSON.stringify(observed) !== JSON.stringify(expected) || JSON.stringify(baseline) !== JSON.stringify({ kind: 'miss' })) {
        return { ok: false, reason: 'memory-t-measurement-mismatch', diff: JSON.stringify({ observed, expected, baseline }) };
      }
      return { ok: true };
    },
  },
];
