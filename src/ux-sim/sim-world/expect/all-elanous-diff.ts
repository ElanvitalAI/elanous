import { computeDiffBenchmark, type Arm, type SeededEvent } from '../../../self-implement/all-elanous-diff.js';
import type { SimWorldScenario } from '../types.js';

/** Synthetic observations of the same goal in three arms; timestamps are milliseconds. */
export function fixtureEvents(seed: number): SeededEvent[] {
  const start = Math.abs(Math.floor(seed)) * 1000;
  const specs: readonly [Arm, number, number, boolean, boolean][] = [
    ['all-elanous', 1, 2, true, true],
    ['mixed', 2, 4, true, false],
    ['external-only', 3, 6, false, false],
  ];
  return specs.flatMap(([arm, delay, cost, correct, reused]) => {
    const event = (kind: SeededEvent['kind'], t: number, extra: Partial<SeededEvent> = {}): SeededEvent =>
      ({ arm, goal: 'same-goal', kind, t: start + t, ...extra });
    return [
      event('turn-start', 0), event('progress-event', delay * 10),
      event('needs-you', 40, { correct }), event('turn-end', 50),
      event('state-change', 50 + delay * 10), event('brain-switch', 90),
      ...(arm === 'external-only' ? [event('redo', 91)] : []),
      ...(reused ? [event('lesson-learned', 92, { reusedLesson: 'lesson-1' })] : []),
      event('turn-end', 100 + delay * 10), event('cost-event', 150, { amount: cost }),
    ];
  });
}

const expected = [
  ['needs-you-accuracy', 1, 1, 0],
  ['mid-progress-visibility-latency', 10, 20, 30],
  ['brain-switch-redo-rate', 0, 0, 1],
  ['handoff-latency', 10, 20, 30],
  ['cross-pane-lesson-reuse', 1, 0, 0],
  ['cost-per-goal', 2, 4, 6],
  ['time-to-done', 110, 120, 130],
] as const;

export function checkEvents(events: readonly SeededEvent[]): { ok: true } | { ok: false; reason: string; diff: string } {
  const result = computeDiffBenchmark(events);
  const actual = result.table.map(({ measure, byArm }) => [measure, byArm['all-elanous'], byArm.mixed, byArm['external-only']]);
  if (!result.eventBacked || JSON.stringify(actual) !== JSON.stringify(expected)) {
    return { ok: false, reason: 'three-arm-seven-measure mismatch', diff: JSON.stringify({ actual, expected }) };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ALL-ELANOUS-DIFF',
  title: 'Three arms compared on seven event-derived measures',
  async run(ctx) {
    const events = fixtureEvents(ctx.seed);
    const outcome = checkEvents(events);
    ctx.recorder.event('benchmark.all-elanous-diff', { seed: ctx.seed, arms: 3, measures: 7, events: events.length, ok: outcome.ok });
    return outcome;
  },
}];
