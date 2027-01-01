// LIVE-EYES-KOREAN-BENCH-REST-OPEN — the shipped benchmark runner against a deterministic service double.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatBench, runBench, type BenchService } from '../../../live-eyes/bench.js';
import type { SimWorldScenario } from '../types.js';

const COST = 0.01;
const measurement = (observed: string | null = null) => ({ observed, firstAudioMs: 300, silenceMs: 2_000, usd: COST });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-KOREAN-BENCH-REST-OPEN',
  title: 'Korean live-eyes benchmark preserves measurements, budget progress, and refusal state',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'benchmark');
    const completeService = (): BenchService => ({
      maximumTrialUsd: COST,
      async run(trial, maximumUsd) {
        assert.equal(maximumUsd, COST, 'service must receive the reserved per-trial cap');
        return measurement(trial.kind === 'page' ? trial.answer : trial.prompt);
      },
    });

    // C1: two complete runs make the current/previous comparison literal and independent.
    const first = await runBench(root, 1, completeService());
    const second = await runBench(root, 1, completeService());
    const comparison = formatBench(second);
    assert.equal(first.current.correctOrders, 20, 'C1 expected all independently supplied orders to be right');
    assert.equal(second.previous?.correctOrders, 20, 'C1 expected the previous run beside the current run');
    assert.match(comparison, /Correct orders \| 20\/20 \| 20\/20/);
    assert.match(comparison, /First audio \| 300\.0 ms \(n=27\) \| 300\.0 ms \(n=27\)/);
    assert.match(comparison, /Time to silence \| 2000\.0 ms \(n=27\) \| 2000\.0 ms \(n=27\)/);
    ctx.recorder.event('LIVE-EYES-KOREAN-BENCH-REST-OPEN.C1', { current: 20, previous: 20, firstAudioMs: 300, silenceMs: 2000 });

    // C2: the next trial is not started when its reservation would cross the call cap.
    let limitedCalls = 0;
    const limited = await runBench(join(ctx.universeRoot, 'limited'), 0.025, {
      maximumTrialUsd: COST,
      async run() { limitedCalls += 1; return measurement(); },
    });
    assert.equal(limitedCalls, 2, 'C2 expected only two calls below the money limit');
    assert.equal(limited.current.completed, 2, 'C2 expected the completed count to report progress');
    assert.ok(limited.current.spentUsd < 0.025, 'C2 expected spending to remain below the call limit');
    assert.match(formatBench(limited), /Completed \| 2\/27 \| unknown/);
    ctx.recorder.event('LIVE-EYES-KOREAN-BENCH-REST-OPEN.C2', { completed: 2, spentUsd: 0.02, limitUsd: 0.025 });

    // C3: a refusal after three successes does not discard those measurements.
    let refusalCalls = 0;
    const refused = await runBench(join(ctx.universeRoot, 'refused'), 1, {
      maximumTrialUsd: COST,
      async run() {
        refusalCalls += 1;
        if (refusalCalls === 4) throw new Error('simulated service refusal');
        return measurement();
      },
    });
    const saved = JSON.parse(readFileSync(join(ctx.universeRoot, 'refused', 'live-eyes', 'bench', 'last.json'), 'utf8')) as typeof refused.current;
    assert.equal(refused.current.status, 'service-error');
    assert.equal(refused.current.completed, 3, 'C3 expected measurements before refusal to remain counted');
    assert.equal(refused.current.firstAudioMs.length, 3, 'C3 expected pre-refusal timing measurements to remain');
    assert.equal(saved.completed, 3, 'C3 expected the durable result to retain pre-refusal progress');
    assert.equal(saved.silenceMs[2], 2000, 'C3 expected the last pre-refusal silence measurement to remain');
    ctx.recorder.event('LIVE-EYES-KOREAN-BENCH-REST-OPEN.C3', { refusalAtCall: 4, retained: 3 });

    // C4: validation happens before any run starts or benchmark directory is created.
    let unboundedCalls = 0;
    await assert.rejects(
      runBench(join(ctx.universeRoot, 'unbounded'), Number.NaN, {
        maximumTrialUsd: COST,
        async run() { unboundedCalls += 1; return measurement(); },
      }),
      /positive spending limit is required/,
    );
    assert.equal(unboundedCalls, 0, 'C4 expected no service call without an explicit limit');
    assert.equal(existsSync(join(ctx.universeRoot, 'unbounded')), false, 'C4 expected no benchmark to start without a limit');
    ctx.recorder.event('LIVE-EYES-KOREAN-BENCH-REST-OPEN.C4', { started: false, serviceCalls: 0 });
    return { ok: true };
  },
}];
