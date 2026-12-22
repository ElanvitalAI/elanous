// LAND/TRAIN-PRETSC-HOST-FIT (12-08 20:39 landing audit top-1) — scenes on the real pick functions with the shipped YAML.
// Live incident (train.jsonl 12-08 11:04–11:36Z): pre-tsc@minih rc=124 at 623–957 s for 6 different cars while minim5 answered the
// same kind of pre-tsc in 2–47 s — each new car took minih first (capacity ⊕ RAM order · per-car exclusion only) and was held a tick.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy } from './plan.js';
import { pretscAttemptOf, pretscHostFit, pretscWithRepick, readPretscAttempts } from './pretsc-fit.js';
import type { ShardResult } from './body.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const fit = policy.freshness.pretscHostFit!;
const T = policy.freshness.pretscTimeoutSec;
const NOW = Date.parse('2026-12-08T11:40:00Z');
const row = (at: string, host: string, verdict: string, sec: number, timeoutSec = T, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ at, event: 'train.shard-attempt', shard: 'tsc', host, carsKey: '[]', verdict, sec, timeoutSec, ...extra });
/** the 12-08 11:04–11:40Z pre-tsc rows (train.jsonl · rounded to the minute) */
const LEDGER = [
  row('2026-12-08T10:53:00Z', 'minih', 'green', 206),
  row('2026-12-08T10:55:00Z', 'minih', 'green', 680),
  row('2026-12-08T11:04:00Z', 'minih', 'unmeasured', 624),
  row('2026-12-08T11:04:30Z', 'minih', 'unmeasured', 679),
  row('2026-12-08T11:09:00Z', 'minih', 'unmeasured', 800),
  row('2026-12-08T11:14:00Z', 'minih', 'green', 92),
  row('2026-12-08T11:19:00Z', 'minih', 'green', 764),
  row('2026-12-08T11:23:00Z', 'minih', 'unmeasured', 623),
  row('2026-12-08T11:36:00Z', 'minih', 'unmeasured', 957),
  row('2026-12-08T10:50:00Z', 'minim5', 'green', 175),
  row('2026-12-08T11:38:00Z', 'minim5', 'green', 45),
  row('2026-12-08T11:39:00Z', 'minim5', 'green', 47),
  row('2026-12-08T11:39:30Z', 'minim5', 'green', 25),
  // the combined check's tsc (check.timeout_sec bound) is not a pre-tsc
  row('2026-12-08T11:30:00Z', 'msb1', 'unmeasured', 1800, policy.check.timeoutSec),
].join('\n');
const attempts = readPretscAttempts(LEDGER, T, policy.check.timeoutSec, NOW - (fit.windowMin + fit.benchMin) * 60_000);

describe('LAND/TRAIN-PRETSC-HOST-FIT', () => {
  test('the policy block is in the shipped YAML (no literal in code) · timeout cut is the pre-tsc budget', () => {
    // 출처: #44323 — the shipped land-train.yaml pretscHostFit block these scenes pin (measured from the 12-08 minih/minim5 incident)
    expect(fit).toEqual({ windowMin: 60, minSamples: 3, fitRatio: 0.8, benchAfter: 2, benchMin: 30, repick: 1, perHost: 1, waitPollSec: 10 });
    expect(attempts.every(a => a.timeoutSec === T)).toBe(true);
    expect(attempts.some(a => a.host === 'msb1')).toBe(false);
  });

  test('RED→GREEN: minih (2 trailing timeouts) is benched · the next car picks minim5, not minih', () => {
    const pool = ['minih', 'minim5', 'msb1'];
    // RED (before): no fitness read — the pool order stands and minih is picked again
    expect(pool[0]).toBe('minih');
    const f = pretscHostFit(pool, attempts, fit, T, NOW);
    expect(f.benched.map(b => b.host)).toEqual(['minih']);
    expect(f.benched[0]!.streak).toBe(2);
    expect(f.hosts[0]).toBe('minim5');
    expect(f.hosts).not.toContain('minih');
    expect(f.allBenched).toBe(false);
  });

  test('the bench ends bench_min after the last timeout · then minih is unfit (p90 > timeout·fit_ratio) and rides behind', () => {
    const later = Date.parse('2026-12-08T11:36:00Z') + fit.benchMin * 60_000 + 1;
    const f = pretscHostFit(['minih', 'minim5'], attempts, fit, T, later);
    expect(f.benched).toEqual([]);
    expect(f.hosts).toEqual(['minim5', 'minih']);
    expect(f.unfit[0]).toMatchObject({ host: 'minih' });
    expect(f.unfit[0]!.p90).toBeGreaterThan(T * fit.fitRatio);
  });

  test('edge: a green ends the streak · a host with fewer than min_samples keeps its place · all benched → pool unchanged', () => {
    const withGreen = readPretscAttempts(LEDGER + '\n' + row('2026-12-08T11:39:00Z', 'minih', 'green', 120), T, policy.check.timeoutSec, 0);
    expect(pretscHostFit(['minih'], withGreen, fit, T, NOW).benched).toEqual([]);
    const f = pretscHostFit(['newhost', 'minih', 'minim5'], attempts, fit, T, NOW);
    expect(f.hosts).toEqual(['newhost', 'minim5']);
    const all = pretscHostFit(['minih'], attempts, fit, T, NOW);
    expect(all).toMatchObject({ hosts: ['minih'], allBenched: true });
  });

  test('review r1: the recorded rc decides a timeout — an early rc 124 benches · a long rc 2 does not', () => {
    const rows = [
      row('2026-12-08T11:30:00Z', 'early', 'unmeasured', 300, T, { pretsc: true, rc: 124 }),
      row('2026-12-08T11:35:00Z', 'early', 'unmeasured', 310, T, { pretsc: true, rc: 124 }),
      row('2026-12-08T11:30:00Z', 'slotwait', 'unmeasured', 700, T, { pretsc: true, rc: 2 }),
      row('2026-12-08T11:35:00Z', 'slotwait', 'unmeasured', 710, T, { pretsc: true, rc: 2 }),
    ].join('\n');
    const a = readPretscAttempts(rows, T, policy.check.timeoutSec, 0);
    const f = pretscHostFit(['early', 'slotwait'], a, fit, T, NOW);
    expect(f.benched.map(b => b.host)).toEqual(['early']);
    expect(f.hosts).toEqual(['slotwait']);
  });

  test('review r1: unfit hosts ride behind the fit ones by p90 ascending (fit hosts keep the capacity order)', () => {
    const rows = ['b', 'c'].flatMap((h, i) => [1, 2, 3].map(k => row(`2026-12-08T11:${10 + k}:00Z`, h, 'green', (i ? 500 : 590) + k, T, { pretsc: true, rc: 0 })));
    rows.push(...[1, 2, 3].map(k => row(`2026-12-08T11:${20 + k}:00Z`, 'a', 'green', 40, T, { pretsc: true, rc: 0 })));
    const f = pretscHostFit(['b', 'c', 'x', 'a'], readPretscAttempts(rows.join('\n'), T, policy.check.timeoutSec, 0), fit, T, NOW);
    expect(f.hosts).toEqual(['x', 'a', 'c', 'b']);
  });

  test('RED→GREEN: a pre-tsc timeout re-picks the next host in the same tick instead of holding the car', async () => {
    const world = (hosts: string[]): Promise<ShardResult> => Promise.resolve(hosts[0] === 'minih'
      ? { verdict: 'unmeasured', detail: 'pre-tsc@minih rc=124 · ', signature: 'tsc:124' }
      : { verdict: 'green', detail: `pre-tsc@${hosts[0]} rc=0 · TSC_PREFLIGHT result=passed` });
    // RED (before · repick 0): the car is held
    expect((await pretscWithRepick(['minih', 'minim5'], ['minih', 'minim5'], 0, world, () => {})).verdict).toBe('unmeasured');
    const notes: unknown[] = []; const calls: string[][] = [];
    const r = await pretscWithRepick(['minih', 'minim5'], ['minih', 'minim5'], fit.repick, (h, p) => { calls.push(h); return world(h); }, (n) => notes.push(n));
    expect(r.verdict).toBe('green');
    expect(calls).toEqual([['minih', 'minim5'], ['minim5']]);
    expect(notes).toEqual([{ event: 'train.pretsc-repick', from: 'minih', rc: 124, to: ['minim5'] }]);
  });

  test('edge: no re-pick on a red, a quick unmeasured (rc 2) or with no host left', async () => {
    let n = 0;
    const once = (res: ShardResult) => async () => { n++; return res; };
    await pretscWithRepick(['a', 'b'], ['a', 'b'], 1, once({ verdict: 'red', detail: 'pre-tsc@a rc=1 · TSC_PREFLIGHT result=failed' }), () => {});
    await pretscWithRepick(['a', 'b'], ['a', 'b'], 1, once({ verdict: 'unmeasured', detail: 'pre-tsc@a rc=2 · no-free-slot' }), () => {});
    await pretscWithRepick(['a'], ['a'], 1, once({ verdict: 'unmeasured', detail: 'pre-tsc@a rc=124 · ' }), () => {});
    expect(n).toBe(3);
    expect(pretscAttemptOf('pre-tsc@spot-aws-1 rc=124 · x')).toEqual({ host: 'spot-aws-1', rc: 124 });
  });
});
