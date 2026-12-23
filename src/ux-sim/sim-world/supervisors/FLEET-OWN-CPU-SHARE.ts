import type { SimWorldScenario } from '../types.js';
import { proveOwnCpuShare } from './DESK-OWN-CPU-SHARE.js';

const cell = 'FLEET-OWN-CPU-SHARE', maxChildren = 1;
const liveMeasurementNote = 'The CPU a round gets on HQ (12-24: 2.5 s in 30 s as one of some hundred children) needs the live host and is not imitated here.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'The rounds of the fleet and the doctor that opens repairs get a CPU share of their own',
  async run(ctx) {
    for (const share of [{ stageName: 'refill', graphs: ['fleet-refill'] }, { stageName: 'ship', graphs: ['fleet-ship'] },
      { stageName: 'fleet', graphs: ['fleet-conductor'], dedicated: false }, { stageName: 'chair', graphs: ['tc-super-agent', 'run-doctor-agent'] }]) {
      const result = await proveOwnCpuShare(ctx, { cell, maxChildren, liveMeasurementNote, ...share });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
