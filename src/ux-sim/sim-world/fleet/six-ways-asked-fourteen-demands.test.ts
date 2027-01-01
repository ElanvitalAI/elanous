import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFourteenDemandChecks, simWorldScenarios } from './six-ways-asked-fourteen-demands.js';
import { createTestRecorder } from '../test-support.js';
import { classifySimWorldOutcome, judgeSimWorldScenario } from '../expect.js';
import { readSimWorldExpectTable } from '../expect-load.js';
for (const seed of [1, 2, 3]) test(`SIX-WAYS-ASKED-FOURTEEN-DEMANDS seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fourteen-scene-'));
  try {
    const result = await runFourteenDemandChecks({ world: 'fleet', scenarioId: 'SIX-WAYS-ASKED-FOURTEEN-DEMANDS', seed, engine: 'legacy', universeRoot, recorder: createTestRecorder(), readProduct: () => '', random: () => 0.5, device: <T>(id: string): T => { throw new Error(`unexpected device ${id}`); } });
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('unmeasured comparison is the registered red, not a pass or an unrelated failure', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fourteen-reason-'));
  try {
    const row = readSimWorldExpectTable('src/ux-sim/worlds/sim-world-expect.json').entries['fleet/SIX-WAYS-ASKED-FOURTEEN-DEMANDS']!;
    const result = await simWorldScenarios[0]!.run({ world: 'fleet', scenarioId: 'SIX-WAYS-ASKED-FOURTEEN-DEMANDS', seed: 1, engine: 'legacy', universeRoot, recorder: createTestRecorder(), readProduct: () => '', random: () => 0.5, device: <T>(id: string): T => { throw new Error(`unexpected device ${id}`); } });
    const outcome = classifySimWorldOutcome(result);
    expect(outcome.actual).toBe('fail');
    expect(outcome.reason).toBe('subscription comparison not measured');
    const input = { expected: row.expect, redReason: row.redReason ?? null, actual: outcome.actual, observedReason: outcome.reason, previouslyGreen: false, promote: false };
    expect(judgeSimWorldScenario(input)).toBe('xfail');
    expect(judgeSimWorldScenario({ ...input, observedReason: 'unrelated failure' })).toBe('wrong-reason-red');
    expect(judgeSimWorldScenario({ ...input, observedReason: null })).toBe('unmeasured');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
