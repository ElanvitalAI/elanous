// Synthetic-only scene: no live service or real voices and pictures are used.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { benchEntry } from '../../../../scripts/live-eyes/bench.js';
import type { BenchService } from '../../../live-eyes/bench.js';
import type { SimWorldScenario } from '../types.js';

const cost = 0.01; // not-policy: synthetic service reservation and charge
const limit = 1; // not-policy: synthetic benchmark budget
const firstMs = 300; // not-policy: synthetic first sound
const silenceMs = 2000; // not-policy: synthetic interruption latency
const fake = (): BenchService => {
  let orders = 0;
  return { maximumTrialUsd: cost, async run(trial) {
    if (trial.kind === 'order') orders++;
    return { observed: trial.kind === 'page' ? trial.answer : trial.kind === 'order' && orders === 20 ? null : trial.prompt, firstAudioMs: firstMs, silenceMs, usd: cost };
  } };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-KOREAN-BENCH',
  title: 'Synthetic Korean benchmark compares progress and preserves refusals',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'bench-scene');
    const output: string[] = [];
    const write = (text: string) => output.push(text);
    await benchEntry({ root, limitUsd: limit, service: fake(), write });
    const second = await benchEntry({ root, limitUsd: limit, service: fake(), write });
    assert.equal(second.current.correctOrders, 19, `U1 expected 19 correct orders, observed ${second.current.correctOrders}`);
    assert.ok(output[1]?.includes('Correct orders | 19/20 | 19/20'), `C1 expected current and previous order counts; observed ${output[1]}`);
    assert.ok(output[1]?.includes('First audio | 300.0 ms (n=27) | 300.0 ms (n=27)'), `C1 expected first audio comparison; observed ${output[1]}`);
    assert.ok(output[1]?.includes('Time to silence | 2000.0 ms (n=27) | 2000.0 ms (n=27)'), `U1 expected two-second silence comparison; observed ${output[1]}`);
    let calls = 0;
    const limited = await benchEntry({ root: join(root, 'limit'), limitUsd: 0.025, service: { maximumTrialUsd: cost, async run() { calls++; return { observed: null, firstAudioMs: firstMs, silenceMs, usd: cost }; } }, write }); // not-policy: synthetic cap
    assert.equal(calls, 2, `C2 expected two calls before the cap, observed ${calls}`);
    assert.equal(limited.current.completed, 2, `C2 expected progress 2, observed ${limited.current.completed}`);
    assert.ok(limited.current.spentUsd <= 0.025, `C2 expected spending at most 0.025, observed ${limited.current.spentUsd}`); // not-policy: synthetic cap
    calls = 0;
    const refused = await benchEntry({ root: join(root, 'refusal'), limitUsd: limit, service: { maximumTrialUsd: cost, async run() { if (++calls === 4) throw new Error('refused'); return { observed: null, firstAudioMs: firstMs, silenceMs, usd: cost }; } }, write }); // not-policy: synthetic refusal after three calls
    assert.equal(refused.current.status, 'service-error', `E1 expected service-error, observed ${refused.current.status}`);
    assert.equal(refused.current.completed, 3, `E1 expected three retained measurements, observed ${refused.current.completed}`);
    assert.equal(refused.current.silenceMs.length, 3, `E1 expected three retained timings, observed ${refused.current.silenceMs.length}`);
    calls = 0;
    let rejected = false;
    try { await benchEntry({ root: join(root, 'missing'), limitUsd: NaN, service: { maximumTrialUsd: cost, async run() { calls++; throw new Error('unexpected'); } }, write }); } catch { rejected = true; }
    assert.ok(rejected && calls === 0, `E2 expected rejection and zero calls, observed rejected=${rejected} calls=${calls}`);
    ctx.recorder.event('LIVE-EYES-KOREAN-BENCH', { completed: second.current.completed, correctOrders: second.current.correctOrders });
    return { ok: true };
  },
}];
