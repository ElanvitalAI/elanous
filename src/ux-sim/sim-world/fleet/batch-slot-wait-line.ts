import { runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BATCH-SLOT-WAIT-LINE',
  title: 'Slot remeasurements are visible without changing batch outcomes',
  async run(ctx) {
    const lines: string[] = [];
    const original = process.stderr.write;
    process.stderr.write = ((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write;
    try {
      const launches: string[] = [];
      const fleet: RunFleetBatchInput['fleet'] = {
        async spawn(req) { launches.push(req.goal!); return { ok: true, workerId: req.goal!, driver: 'child-harness', selection: null }; },
        async collect(id) { return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: { salvaged: [], removed: [id], left: [] } }; },
        async stop() { return { ok: true, detail: 'stopped' }; },
      };
      const policy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true, slotWait: { maxMin: 3, remeasureSec: 60 } };
      const host = (load1: number) => ({ hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 16, load1 });
      let time = 0, reads = 0;
      const waiting = await runFleetBatch({ goals: [{ goal: 'wait' }], kind: 'child-harness', fleet, host: host(18), policy,
        now: () => time, sleep: async ms => { time += ms; }, remeasureHost: () => host(++reads === 1 ? 16 : 14) });
      const waitingLines = lines.splice(0);
      const immediate = await runFleetBatch({ goals: [{ goal: 'immediate' }], kind: 'child-harness', fleet, host: host(0), policy, sleep: async () => {} });
      const immediateLines = lines.splice(0);
      time = 0;
      const timeout = await runFleetBatch({ goals: [{ goal: 'timeout' }], kind: 'child-harness', fleet, host: host(18),
        policy: { ...policy, slotWait: { maxMin: 2, remeasureSec: 60 } }, now: () => time, sleep: async ms => { time += ms; }, remeasureHost: () => host(17) });
      const facts = { waitingLines, immediateLines, timeoutLines: lines.splice(0), waiting: waiting.envelopes[0]?.state,
        immediate: immediate.envelopes[0]?.state, timeout: timeout.envelopes[0]?.refusal, launches };
      ctx.recorder.event('fleet.slot-wait', facts);
      const expected = { waitingLines: [
        'slot wait on sim: limited by cpu (ram 3 · cpu 0 · llm —) · free RAM 16384 MB · load1 16 · 120s left\n',
        'slot wait on sim: limited by cpu (ram 3 · cpu 2 · llm —) · free RAM 16384 MB · load1 14 · 60s left\n',
      ], immediateLines: [], timeoutLines: ['slot wait on sim: limited by cpu (ram 3 · cpu 0 · llm —) · free RAM 16384 MB · load1 17 · 60s left\n'],
      waiting: 'done', immediate: 'done', timeout: 'slot-timeout', launches: ['wait', 'immediate'] };
      return JSON.stringify(facts) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'slot wait output or batch outcome differs', diff: JSON.stringify({ facts, expected }) };
    } finally { process.stderr.write = original; }
  },
}];
