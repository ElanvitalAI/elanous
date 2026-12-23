// Partial evidence: local capsule wall time, not historical attribution or policy validation.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOCAL-BATCH-TIMEOUT-YIELD', title: 'Local batch capsule elapsed time',
  async run(ctx) {
    mkdirSync(join(ctx.universeRoot, 'capsules'), { recursive: true });
    let time = 1000;
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn() { return { ok: true, workerId: 'fake', driver: 'child-harness', selection: null }; },
      async collect(id) { time += 12000; return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: null }; },
      async stop() { return { ok: true, detail: 'stopped' }; },
    };
    const result = await runFleetBatch({ goals: [{ goal: 'small' }], kind: 'child-harness', fleet,
      host: { hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 16, load1: 0 },
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true }, now: () => time });
    const facts = { state: result.envelopes[0]?.state, elapsedMs: result.envelopes[0]?.elapsedMs, measurement: result.envelopes[0]?.measurement ?? null };
    ctx.recorder.event('local-batch.elapsed', facts);
    const expected = { state: 'done', elapsedMs: 12000, measurement: null };
    return JSON.stringify(facts) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'elapsed time differs', diff: JSON.stringify({ facts, expected }) };
  },
}];
