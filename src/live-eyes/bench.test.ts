import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORDERS, PAGE_QUESTIONS, TRIALS, formatBench, runBench, type BenchService } from './bench.js';

// Synthetic per-trial cost for budget tests; not a provider price.
const trialCostUsd = 0.01;
const fixture = () => mkdtempSync(join(tmpdir(), 'live-bench-'));
const service = (): BenchService => {
  let n = 0;
  return { maximumTrialUsd: trialCostUsd, async run(trial) { n++; return { observed: n === 20 ? '다른 명령' : trial.kind === 'page' ? trial.answer : trial.prompt, firstAudioMs: 300, silenceMs: 2000, usd: trialCostUsd }; } };
};

test('fixed fixtures and previous run preserve independently observed counts and timings', async () => {
  const root = fixture();
  try {
    expect(ORDERS.length).toBe(20);
    expect(PAGE_QUESTIONS.length).toBe(6);
    expect(new Set(TRIALS.filter((x) => x.kind === 'order').map((x) => x.kind === 'order' && x.noise))).toEqual(new Set(['quiet', 'office', 'street']));
    const first = await runBench(root, 1, service());
    const second = await runBench(root, 1, service());
    expect(first.current.completed).toBe(27);
    expect(first.current.correctOrders).toBe(19);
    expect(first.current.correctPages).toBe(6);
    expect(formatBench(second)).toContain('Correct orders | 19/20 | 19/20');
    expect(formatBench(second)).toContain('Time to silence | 2000.0 ms (n=27) | 2000.0 ms (n=27)');
    expect(first.current.firstAudioMs[0]).toBe(300);
    expect(first.current.silenceMs[0]).toBe(2000);
    expect(second.previous).toEqual(first.current);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('limit and refusal leave completed measurements intact', async () => {
  const root = fixture();
  try {
    let calls = 0;
    const partial = await runBench(root, 0.025, { maximumTrialUsd: trialCostUsd, async run() { calls++; return { observed: null, firstAudioMs: 100, silenceMs: null, usd: trialCostUsd }; } });
    expect(calls).toBe(2);
    expect(partial.current.completed).toBe(2);
    expect(partial.current.status).toBe('limit');
    const refused = await runBench(root, 1, { maximumTrialUsd: trialCostUsd, async run() { if (++calls === 4) throw new Error('refused'); return { observed: null, firstAudioMs: 100, silenceMs: null, usd: trialCostUsd }; } });
    expect(refused.current.completed).toBe(1);
    expect(refused.current.status).toBe('service-error');
    expect(refused.current.spentUsd).toBe(0.02);
    expect(refused.previous?.completed).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('missing limit refuses before a service call', async () => {
  const root = fixture();
  try {
    let calls = 0;
    await expect(runBench(root, NaN, { maximumTrialUsd: trialCostUsd, async run() { calls++; throw new Error('must not run'); } })).rejects.toThrow('A positive spending limit is required');
    expect(calls).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
