import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { sh } from '../../../land-graph/train/live.js';
import { pretscWithRepick } from '../../../land-graph/train/pretsc-fit.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './train-serve-hol.js';

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ctxOf = (seed: number, engine: 'legacy' | 'graph'): SimWorldScenarioContext => ({
  world: 'supervisors',
  scenarioId: 'TRAIN-SERVE-HOL',
  seed,
  engine,
  universeRoot: '/nonexistent',
  recorder: { event: () => {} },
  random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
  device: () => { throw new Error('no device'); },
} as unknown as SimWorldScenarioContext);

test('TRAIN-SERVE-HOL passes across seeds 1-5 on both engines', async () => {
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = await simWorldScenarios[0]!.run(ctxOf(seed, engine));
      out.push(`${engine}/${seed} ${r.ok ? 'green' : `${r.reason}: ${r.diff}`}`);
    }
  }
  expect(out).toEqual([
    'legacy/1 green', 'legacy/2 green', 'legacy/3 green', 'legacy/4 green', 'legacy/5 green',
    'graph/1 green', 'graph/2 green', 'graph/3 green', 'graph/4 green', 'graph/5 green',
  ]);
}, 120_000);

test('sh honors AbortSignal and tears down the child process group immediately', async () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const ac = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 120);
  const childSleepSec = policy.intake.idleSec;
  const r = await sh('zsh', ['-c', `trap "" TERM; sleep ${childSleepSec}; echo late`], {
    timeoutMs: policy.freshness.pretscTimeoutSec * 1000,
    killGraceMs: 200,
    signal: ac.signal,
  });
  expect(r.rc).toBe(124);
  expect(r.out).not.toContain('late');
  expect((Date.now() - t0) / 1000).toBeLessThan(childSleepSec); // 출처: aborted well before policy.intake.idleSec
});

test('pretscWithRepick stops on shared deadline exhaustion or abort signal', async () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const capMs = policy.freshness.pretscTimeoutSec * 1000;
  let now = 5_000_000;
  let calls = 0;
  const r = await pretscWithRepick(
    ['msb1', 'minim5'],
    ['msb1', 'minim5'],
    policy.freshness.pretscHostFit!.repick,
    async (hosts) => {
      calls++;
      now += capMs + 170_000;
      return { verdict: 'unmeasured', detail: `pre-tsc@${hosts[0]} rc=124 · 770s` };
    },
    () => {},
    { deadlineMs: now + capMs, now: () => now },
  );
  expect(calls).toBe(1);
  expect(r.verdict).toBe('unmeasured');

  const ac = new AbortController();
  ac.abort();
  let abortedCalls = 0;
  const aborted = await pretscWithRepick(
    ['msb1'],
    ['msb1'],
    1,
    async () => { abortedCalls++; return { verdict: 'green', detail: 'ok' }; },
    () => {},
    { signal: ac.signal },
  );
  expect(abortedCalls).toBe(0);
  expect(aborted.verdict).toBe('unmeasured');
});
