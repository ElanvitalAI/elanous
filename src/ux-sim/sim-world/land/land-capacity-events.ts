// LAND-CAPACITY-AUTOSCALE-1 — synthetic capacity and failure events for the land stage.
// Three seeds, no live hosts and no GitHub:
//   rising-ready   ready count and age climb while slots stay at 1 → the cap grows
//   falling-load   the queue drains and conflict refusals stay under the loss bar → the raised cap holds
//   refusal-recovery  unmerged-conflict refusals shrink the cap, then a clean window grows it again
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseStageSlotsPolicy, planStageCap, stageSignals, type StageCapPlan, type StageSignal } from '../../../kit/stage-slots/index.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const CAPACITY_EVENT_SEEDS = ['rising-ready', 'falling-load', 'refusal-recovery'] as const;
export type CapacityEventSeed = typeof CAPACITY_EVENT_SEEDS[number];

const T0 = Date.parse('2026-12-08T00:00:00Z');
const MIN = 60_000;

export interface CapacityEvent {
  readonly atMin: number;
  readonly waiting: number;
  readonly cap: number;
  readonly done: number;
  readonly ready: number;
  readonly readyAgeMaxMin: number;
  readonly refused: Readonly<Record<string, number>>;
}

export interface CapacitySeedTrace {
  readonly seed: CapacityEventSeed;
  readonly events: readonly CapacityEvent[];
  readonly ready: readonly number[];
  readonly ageMaxMin: readonly number[];
  readonly caps: readonly number[];
  readonly deltas: readonly number[];
}

const row = (e: CapacityEvent): Record<string, unknown> => ({
  at: new Date(T0 + e.atMin * MIN).toISOString(),
  stage: 'land',
  waiting: e.waiting,
  cap: e.cap,
  done: e.done,
  ready: e.ready,
  readyAgeMaxMin: e.readyAgeMaxMin,
  refused: e.refused,
});

/** Literal synthetic rows. Numbers are the scene's own, not read back from the planner. */
export function capacityEvents(seed: CapacityEventSeed): readonly CapacityEvent[] {
  if (seed === 'rising-ready') {
    return [
      { atMin: 0, waiting: 4, cap: 1, done: 0, ready: 4, readyAgeMaxMin: 10, refused: {} },
      { atMin: 5, waiting: 8, cap: 1, done: 0, ready: 8, readyAgeMaxMin: 20, refused: {} },
      { atMin: 10, waiting: 12, cap: 1, done: 0, ready: 12, readyAgeMaxMin: 30, refused: {} },
    ];
  }
  if (seed === 'falling-load') {
    return [
      { atMin: 0, waiting: 2, cap: 6, done: 4, ready: 6, readyAgeMaxMin: 25, refused: {} },
      { atMin: 5, waiting: 1, cap: 6, done: 3, ready: 3, readyAgeMaxMin: 12, refused: { 'unmerged-conflict': 1 } },
      { atMin: 10, waiting: 0, cap: 6, done: 2, ready: 0, readyAgeMaxMin: 0, refused: {} },
    ];
  }
  return [
    { atMin: 0, waiting: 6, cap: 8, done: 1, ready: 8, readyAgeMaxMin: 15, refused: { 'unmerged-conflict': 3 } },
    { atMin: 5, waiting: 6, cap: 8, done: 1, ready: 8, readyAgeMaxMin: 20, refused: { 'unmerged-conflict': 2 } },
    { atMin: 10, waiting: 6, cap: 8, done: 1, ready: 8, readyAgeMaxMin: 25, refused: { 'unmerged-conflict': 2 } },
    { atMin: 45, waiting: 8, cap: 1, done: 3, ready: 4, readyAgeMaxMin: 8, refused: {} },
    { atMin: 50, waiting: 8, cap: 1, done: 3, ready: 6, readyAgeMaxMin: 10, refused: {} },
    { atMin: 55, waiting: 8, cap: 1, done: 3, ready: 8, readyAgeMaxMin: 12, refused: {} },
  ];
}

function landPolicy() {
  const doc = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/stage-slots.yaml'), 'utf8'));
  const policy = parseStageSlotsPolicy(doc).stages.land;
  if (!policy) throw new Error('stage-slots land policy is not wired');
  return policy;
}

/** Replay one seed through the product cap planner. Each step appends that event, then plans. */
export function replayCapacitySeed(seed: CapacityEventSeed, laneRoom = 16): CapacitySeedTrace {
  const policy = landPolicy();
  const events = capacityEvents(seed);
  const rows: Record<string, unknown>[] = [];
  const caps: number[] = [];
  const deltas: number[] = [];
  let current = events[0]?.cap ?? policy.start;
  let lastChangeAt: number | null = null;
  for (const event of events) {
    rows.push(row(event));
    const signals: readonly StageSignal[] = stageSignals(rows, 'land');
    const plan: StageCapPlan = planStageCap({
      now: T0 + event.atMin * MIN,
      stage: 'land',
      policy,
      signals,
      current,
      lastChangeAt,
      laneRoom,
      ghShareLeft: 1,
    });
    caps.push(plan.cap);
    deltas.push(plan.delta);
    if (plan.cap !== current) lastChangeAt = T0 + event.atMin * MIN;
    current = plan.cap;
  }
  return {
    seed,
    events,
    ready: events.map((e) => e.ready),
    ageMaxMin: events.map((e) => e.readyAgeMaxMin),
    caps,
    deltas,
  };
}

const SEED_OF: Readonly<Record<string, CapacityEventSeed>> = {
  'LAND-CAPACITY-RISING-READY': 'rising-ready',
  'LAND-CAPACITY-FALLING-LOAD': 'falling-load',
  'LAND-CAPACITY-REFUSAL-RECOVERY': 'refusal-recovery',
};

function judge(trace: CapacitySeedTrace): SimWorldScenarioOutcome {
  if (trace.seed === 'rising-ready') {
    const rose = trace.ready[2]! > trace.ready[0]! && trace.ageMaxMin[2]! > trace.ageMaxMin[0]! && trace.caps.at(-1)! > trace.caps[0]!;
    return rose ? { ok: true } : { ok: false, reason: 'rising ready count and age did not grow the cap', diff: JSON.stringify(trace) };
  }
  if (trace.seed === 'falling-load') {
    const held = trace.ready[2]! < trace.ready[0]! && trace.ageMaxMin[2]! < trace.ageMaxMin[0]! && trace.deltas.every((d) => d === 0) && trace.caps.every((c) => c === 6);
    return held ? { ok: true } : { ok: false, reason: 'falling load shrank a cap that should hold', diff: JSON.stringify(trace) };
  }
  const shrank = trace.caps[2]! < 8 && trace.deltas.slice(0, 3).some((d) => d < 0);
  const recovered = trace.caps.at(-1)! > Math.min(...trace.caps.slice(0, 3));
  return shrank && recovered ? { ok: true } : { ok: false, reason: 'refusal did not shrink then recover', diff: JSON.stringify(trace) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = (Object.entries(SEED_OF) as Array<[string, CapacityEventSeed]>).map(([id, seed]) => ({
  id,
  title: `Synthetic land capacity · ${seed}`,
  async run(ctx) {
    const trace = replayCapacitySeed(seed);
    ctx.recorder.event('land.capacity.seed', { seed, ready: trace.ready, ageMaxMin: trace.ageMaxMin, caps: trace.caps, deltas: trace.deltas });
    return judge(trace);
  },
}));
