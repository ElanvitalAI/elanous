import { describe, expect, test } from 'bun:test';
import { wireWorkPullKnock } from './work-pull-knock.js';
import { knockCadence } from './seat-work-pull.js';

// WORK-NEXT-NO-SIDE-LS-CHILD ② — after «일감 0» the knock backs off (interval × 2^(streak−1), capped) · a claim resets.
describe('work-pull knock · empty backoff', () => {
  const run = (outs: ReadonlyArray<'empty' | 'claim'>, opts: { interval: number; max?: number; ticks: number }) => {
    let t = 0; let i = 0; const pulledAt: number[] = []; let fire: (() => void) | undefined;
    wireWorkPullKnock({
      pull: () => { pulledAt.push(t); const o = outs[Math.min(i++, outs.length - 1)]; return o === 'claim' ? { claimed: 'C' } : { noWork: '일감 0' }; },
      personTurnStarted: () => true,
      intervalMs: opts.interval, ...(opts.max !== undefined ? { emptyBackoffMaxMs: opts.max } : {}),
      now: () => t, schedule: (f) => { fire = f; return () => {}; }, log: () => {},
    });
    for (let k = 1; k <= opts.ticks; k++) { t = k * opts.interval; fire!(); }
    return pulledAt.map((x) => x / opts.interval);
  };

  test('no cap (≤ interval) = every interval — the pre-backoff knock', () => {
    expect(run(['empty'], { interval: 60_000, ticks: 6 })).toEqual([1, 2, 3, 4, 5, 6]);
  });
  test('cap 4× interval: pulls at 1 · 2 · 4 · 8 · 12 · 16 (steady 4×)', () => {
    expect(run(['empty'], { interval: 60_000, max: 240_000, ticks: 16 })).toEqual([1, 2, 4, 8, 12, 16]); // 출처: #45454 (knock.empty_backoff_max_s fixture)
  });
  test('a claim resets the streak', () => {
    expect(run(['empty', 'empty', 'claim', 'empty'], { interval: 60_000, max: 240_000, ticks: 7 })).toEqual([1, 2, 4, 5, 6]); // 출처: #45454 (knock.empty_backoff_max_s fixture)
  });
  test('cadence: an explicit (test) interval = that interval, no backoff · live = the shipped policy', () => {
    expect(knockCadence(5)).toEqual({ intervalMs: 5 });
    expect(knockCadence(undefined)).toEqual({ intervalMs: 60_000, emptyBackoffMaxMs: 240_000 });
  });
});
